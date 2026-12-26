/**
 * Draw side of WebGL2MultiDeviceVisualizer: per-frame physics/particle
 * stepping (stepSimulation) and the WebGL2 draw calls (renderFrame).
 *
 * Split out of index.js (orchestrator vs draw) to keep that file under the
 * repo's 700-line cap. Stays plain JS per ADR-0001 (WebGL2/GLSL rescue path
 * is intentionally not TypeScript). Plain module functions that take the
 * visualizer as `viz`; the class's `_stepSimulation` / `render` methods
 * delegate here (no prototype mixin).
 */

/** @typedef {import('./index.js').WebGL2MultiDeviceVisualizer} WebGL2MultiDeviceVisualizer */

import { clampFrameDelta } from '../../sim-rate-controller';
import { getDeviceDraw, getParticleUniforms } from '../../devices/device-registry';
import { PAD_LAYOUT } from '../../devices/device-draw';
import { stepParticles } from '../shared/particle-physics';
import { deviceModeIndex } from '../shared/device-physics';
import { CORE_BENCHES } from './core-benches.js';
import { shouldSimulateDevice } from '../shared/device-view';
import {
  getOverviewCullOpts,
  getViewParticleLod,
  getViewMeshLod,
  getMeshDrawDetail,
  getDeviceParticleScale
} from '../shared/view-lod';
import { resolveScaledParticleCount } from '../../devices/particle-budgets';
import { stepJsDevicePlant } from '../../session/apply-wasm-plant';
import { IR_CODE_OFF, irDeviceCode, stepIrView } from '../../thermal/ir-view';
import { labConfig } from '../../config/lab-config';

/** No closed-form path: the bench's particles have state (seg, heron, kelvin, solar), see `stepParticles`. */
const STATEFUL_PARTICLE_MODE_MAX = 3.5;

/**
 * Physics step: LabSession plant + CPU device/particle visuals.
 * @param {WebGL2MultiDeviceVisualizer} viz
 * @param {number} deltaTime
 * @param {number} speed
 * @returns {number} total particles stepped this frame
 */
export function stepSimulation(viz, deltaTime, speed) {
  const { simSteps, replayLocked, useWasm, drive } = viz.session.stepPlant(deltaTime, speed, {
    qualityLevel: viz.profiler?.qualityLevel,
    frameTimeMs: viz.profiler?.lastFrameTimeMs,
    gpuTimeMs: viz.profiler?.lastGpuTimeMs
  });
  const focus = viz.session.plantFocus();

  const substeps = simSteps.length || 1;
  const subDt = deltaTime / Math.max(substeps, 1);
  let totalParticles = 0;
  const canvasAspect = (viz.canvas.width || 1) / Math.max(1, viz.canvas.height || 1);
  const cullCamera = viz.camera?.camera;
  const cullOpts = getOverviewCullOpts({ aspect: canvasAspect });
  const qualityTier = viz.profiler?.qualityTier || 'high';

  for (const device of Object.values(viz.devices)) {
    if (!shouldSimulateDevice(
      viz.currentView,
      viz.devicesEnabled,
      device.id,
      device.config?.position,
      cullCamera,
      cullOpts
    )) continue;

    const core = CORE_BENCHES[device.id];
    if (!core?.stepPlant?.(viz, device)) {
      // The session's substeps, not the wall-clock frame: the JS plant
      // follows speed, pause and a live experiment's cut batch exactly like
      // the operator and the C++ plant (particles below stay on frame time —
      // they are visuals).
      stepJsDevicePlant(device.id, device.physics, focus, { simSteps, drive, useWasm, replayLocked }, core?.plantOpts?.(viz));
    }

    for (let s = 0; s < substeps; s++) {
      const mode = deviceModeIndex(device.id);
      const viewLod = getViewParticleLod(viz.currentView, device.id);
      const scaledCount = Math.max(
        64,
        resolveScaledParticleCount({
          deviceId: device.id,
          baseCount: device.particleCount,
          qualityLevel: viz.profiler?.qualityLevel ?? 1,
          qualityTier,
          viewLod,
          isPlugin: !!device.config?.plugin
        }) || Math.floor(
          device.particleCount * getDeviceParticleScale({
            currentView: viz.currentView,
            deviceId: device.id,
            qualityLevel: viz.profiler?.qualityLevel ?? 1
          })
        )
      );
      device.scaledParticleCount = scaledCount;
      totalParticles += scaledCount;
      stepParticles(device.particles, {
        time: viz.time,
        mode,
        particleCount: scaledCount,
        dt: subDt,
        segOmega: device.physics.segOmega,
        heronVExit: device.physics.heronVExit,
        solarN2: device.physics.solarN2,
        corona: device.physics.corona,
        simClock: viz.simClock,
        path: getDeviceDraw(device.id)?.particlePosition,
        params: getParticleUniforms(device.physics, { time: viz.time, drive }),
        ...core?.particleInputs?.(viz, device, drive)
      });
      core?.afterParticles?.(viz, device);
    }
  }

  return totalParticles;
}

/**
 * One WebGL2 frame: step, draw, schedule the next frame via `viz.render`.
 * @param {WebGL2MultiDeviceVisualizer} viz
 * @param {number} timestamp rAF timestamp (ms)
 */
export function renderFrame(viz, timestamp) {
  const { cameraController, skyGrid, meshRenderer, particleRenderer } = viz;
  const gl = viz.ctx.gl;
  if (!gl || !cameraController || !skyGrid || !meshRenderer || !particleRenderer) {
    // init() builds all of these before its first render(0); keep the loop alive regardless.
    requestAnimationFrame((t) => viz.render(t));
    return;
  }
  // A background tab pauses rAF; the first frame back must not carry the whole absence (#281).
  const wallDt = clampFrameDelta((timestamp - viz.lastFrameTime) / 1000) || 0.016;
  viz.lastFrameTime = timestamp;
  // Lab time (0 while paused, scaled in slow motion); the camera keeps wall time.
  const deltaTime = viz.session.clock.frame(wallDt);

  if (timestamp % 500 < 20) {
    viz.fps = Math.round(1 / wallDt);
    const fpsEl = document.getElementById('fps');
    if (fpsEl) fpsEl.textContent = String(viz.fps);
  }

  // parseFloat never returns null/undefined, so `?? 50` never fired: a missing
  // or empty slider gave NaN speed and froze viz.time at NaN. Fall back explicitly.
  const speedEl = /** @type {HTMLInputElement | null} */ (document.getElementById('speedControl'));
  const parsedSpeed = parseFloat(speedEl?.value ?? '');
  const rawSpeed = Number.isFinite(parsedSpeed) ? parsedSpeed : 50;
  const speed = 0.05 * Math.pow(400, rawSpeed / 100);
  viz.speedMult = speed;

  viz.time += deltaTime * speed;
  viz.simClock += deltaTime;

  const totalParticles = viz._stepSimulation(deltaTime, speed);

  viz._updateHardwareTwin(wallDt);

  const speedValEl = document.getElementById('speedVal');
  if (speedValEl) speedValEl.textContent = speed.toFixed(2) + '×';

  cameraController.updateCamera(wallDt);
  const viewProj = cameraController.getViewProjMatrix();
  const cameraPos = viz.camera.camera.position;

  viz.session.publishFrame(deltaTime, totalParticles);

  viz.ctx.resize();
  gl.clear(gl.COLOR_BUFFER_BIT | gl.DEPTH_BUFFER_BIT);

  skyGrid.drawSky(viz.time, viz.lightingPreset?.sky?.mode ?? 1);
  skyGrid.drawGrid(viewProj, cameraPos);

  const renderOpts = {
    wireframe: viz.debug.wireframe,
    debugMode: viz.debug.debugMode,
    cameraPos,
    corona: viz.devices.seg?.physics.corona || 0
  };

  const canvasAspect = (viz.canvas.width || 1) / Math.max(1, viz.canvas.height || 1);
  const cullCamera = viz.camera?.camera;
  const cullOpts = getOverviewCullOpts({ aspect: canvasAspect });
  const meshDetail = getMeshDrawDetail(
    getViewMeshLod(viz.currentView, viz.profiler?.qualityLevel ?? 1)
  );
  viz._overviewMeshDetail = meshDetail;
  viz.thermalView ??= labConfig().thermal;
  const thermalView = viz.thermalView;

  for (const device of Object.values(viz.devices)) {
    if (!shouldSimulateDevice(
      viz.currentView,
      viz.devicesEnabled,
      device.id,
      device.config?.position,
      cullCamera,
      cullOpts
    )) continue;
    const pos = device.config.position;
    // IR view (`?thermal=1`): the bench's lumped body follows the plant, and its meshes are drawn by temperature.
    if (thermalView) stepIrView(device.id, device.physics, deltaTime * speed);
    meshRenderer.setThermal(thermalView ? irDeviceCode(device.id, device.physics) : IR_CODE_OFF);
    const tint = device.config.color || [0.5, 0.8, 1.0];
    const mode = deviceModeIndex(device.id);
    const scaledCount = device.scaledParticleCount || device.particleCount;

    const core = CORE_BENCHES[device.id];
    const draw = getDeviceDraw(device.id);
    const focused = viz.currentView === device.id;
    if (meshDetail !== 'skip' || core?.drawAtAnyLod) {
      // Overview mesh LOD: skip barely-visible meshes when quality is critical.
      if (core?.drawAtAnyLod || meshDetail !== 'proxy' || focused) {
        if (core?.drawMesh) {
          core.drawMesh(viz, meshRenderer, device, viewProj, renderOpts, speed);
        } else {
          const mesh = draw?.mesh(device.physics, { time: viz.simClock ?? 0, ir: thermalView }) ?? PAD_LAYOUT;
          meshRenderer.drawPluginDevice(viewProj, pos, mesh.cylinders(), renderOpts);
        }
      }
      if (focused) core?.drawFocusOverlay?.(viz, device, viewProj);
    }

    // Until its path has loaded, a closed-form bench has nowhere to put its parcels.
    if (mode > STATEFUL_PARTICLE_MODE_MAX && !draw) continue;
    particleRenderer.draw(
      device.particles,
      scaledCount,
      viewProj,
      pos,
      mode,
      tint,
      {
        debugParticles: viz.debug.debugParticles,
        battery: device.physics.batteryCharge,
        particleScale: viz.debug.particleScale
      }
    );
  }

  // Overview energy pipes (line-strip Bézier arcs)
  if (viz.isOverviewMode() && viz.energyPipeRenderer) {
    viz.energyPipeRenderer.draw(viewProj, viz.devices, viz.time, {
      devicesEnabled: viz.devicesEnabled
    });
  }

  if (viz.segAnnotations?.enabled) {
    viz.segAnnotations.update();
  }

  requestAnimationFrame((t) => viz.render(t));
}
