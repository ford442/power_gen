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
import { getHeronLayout } from '../../heron-layout';
import { buildMagLevMesh } from '../../devices/quanta/magnetic-levitation';
import { buildHomopolarMesh } from '../../devices/quanta/homopolar-generator';
import { buildHalbachVizMesh, halbachConfigFromState } from '../../devices/quanta/halbach-viz';
import { buildPulseCoilMesh } from '../../devices/quanta/pulse-coil';
import { buildTransformerMesh } from '../../devices/quanta/transformer';
import { buildVdgMesh, VDG_V_BREAK } from '../../devices/quanta/van-de-graaff';
import { buildHallMesh } from '../../devices/quanta/hall-effect';
import { buildLorentzSledMesh, LORENTZ } from '../../devices/quanta/lorentz-sled';
import { buildJumpingRingMesh, RING } from '../../devices/quanta/jumping-ring';
import { dropTubeMeshFromState } from '../../devices/quanta/drop-tube';
import { homeSolarMeshFromState } from '../../devices/quanta/home-solar';
import { scooterMeshFromState } from '../../devices/quanta/e-scooter-mesh';
import { advancePeltierAir, buildPeltierMesh, peltierMeshTemps } from '../../devices/core/peltier-mesh';

const NO_PELTIER_AIR = [0, 0];
import { buildMhdMesh } from '../../devices/core/mhd-mesh';
import { advanceMhdTravel } from '../../devices/core/mhd-parcels';
import { stepParticles } from '../shared/particle-physics';
import { deviceModeIndex, kelvinSeedV } from '../shared/device-physics';
import { KelvinEfficiency } from '../../physics/kelvin-dropper';
import { shouldSimulateDevice } from '../shared/device-view';
import {
  getOverviewCullOpts,
  getViewParticleLod,
  getViewMeshLod,
  getMeshDrawDetail,
  getDeviceParticleScale
} from '../shared/view-lod';
import { resolveScaledParticleCount } from '../../devices/particle-budgets';
import { segLayoutRingsForDraw } from '../shared/url-params';
import { segOperator } from '../../seg-operator-state';
import { stepJsDevicePlant } from '../../session/apply-wasm-plant';
import { IR_CODE_OFF, irDeviceCode, stepIrView } from '../../thermal/ir-view';
import { labConfig } from '../../config/lab-config';

/** Scene height of the Heron nozzle mouth for the active layout preset (its `flow.apexY`). */
let heronNozzleCache = { preset: '', y: 6.1 };
function heronNozzleY(viz) {
  const preset = viz?.heronLayoutPreset || 'classic';
  if (heronNozzleCache.preset !== preset) heronNozzleCache = { preset, y: getHeronLayout(preset).flow.apexY };
  return heronNozzleCache.y;
}

/** Build flat [x,z,...] roller positions from SEG layout + spin. */
function layoutRollerPositions(layout, time, speedMult, segOmega) {
  if (!layout?.rings?.length) return new Float32Array(0);
  const total = layout.totalRollers || 0;
  const out = new Float32Array(total * 2);
  let offset = 0;
  const spin = Math.max(0.05, segOmega || 0) * speedMult;
  for (const ring of layout.rings) {
    const R = ring.orbitRadiusM * layout.worldScale;
    const n = ring.count;
    const speed = (ring.speed ?? 1) * spin * 0.5;
    for (let i = 0; i < n; i++) {
      const angle = (i / n) * Math.PI * 2 + time * speed + (ring.index ?? 0) * 0.22;
      out[offset * 2] = Math.cos(angle) * R;
      out[offset * 2 + 1] = Math.sin(angle) * R;
      offset++;
    }
  }
  return out;
}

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

    if (device.id === 'seg') {
      device.physics.segOmega = segOperator.physics.segOmega;
      device.physics.corona = segOperator.physics.corona;
      device.physics.magneticFieldStrength = segOperator.magneticFieldStrength;
      device.physics.energyLevel = segOperator.physics.segOmega;
    } else {
      // The session's substeps, not the wall-clock frame: the JS plant
      // follows speed, pause and a live experiment's cut batch exactly like
      // the operator and the C++ plant (particles below stay on frame time —
      // they are visuals).
      const heronLayout = (device.id === 'heron' && viz.heronLayout) || undefined;
      stepJsDevicePlant(device.id, device.physics, focus, { simSteps, drive, useWasm, replayLocked }, { heronLayout });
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
      const peltierAir = device.id === 'peltier' ? advancePeltierAir(device.physics, viz.time) : NO_PELTIER_AIR;
      stepParticles(device.particles, {
        time: viz.time,
        mode,
        particleCount: scaledCount,
        dt: subDt,
        segOmega: device.physics.segOmega,
        heronVExit: device.physics.heronVExit,
        heronNozzleY: device.id === 'heron' ? heronNozzleY(viz) : undefined,
        kelvinDrive: device.id === 'kelvin' ? drive : 0,
        kelvinVolts: device.id === 'kelvin' ? device.physics.kelvinV + kelvinSeedV(device.physics) : 0,
        kelvinTally: device.id === 'kelvin' ? (device.kelvinTally ??= { landed: 0, missed: 0 }) : undefined,
        solarN2: device.physics.solarN2,
        corona: device.physics.corona,
        maglevGap: device.physics.maglevGap,
        maglevFieldT: device.physics.maglevFieldT,
        homopolarRpm: device.physics.homopolarRpm,
        homopolarEmfV: device.physics.homopolarEmfV,
        homopolarAngle: device.physics.homopolarAngle,
        halbachSegmentCount: device.physics.halbachSegmentCount,
        halbachPeakBT: device.physics.halbachPeakBT,
        pulseCoilCurrentA: device.physics.pulseCoilCurrentA,
        pulseCoilBPeakT: device.physics.pulseCoilBPeakT,
        pulseCoilArmatureM: device.physics.pulseCoilArmatureM,
        peltierDeltaT: device.physics.peltierDeltaT,
        peltierCOP: device.physics.peltierCOP,
        peltierAirSink: peltierAir[0],
        peltierAirBlock: peltierAir[1],
        mhdFlowU: device.physics.mhdFlowU,
        mhdBFieldT: device.physics.mhdBFieldT,
        mhdHartmann: device.physics.mhdHartmann,
        mhdTravel: device.id === 'mhd' ? advanceMhdTravel(device.physics, viz.time) : 0,
        transformerIpA: device.physics.transformerIpA,
        transformerIsA: device.physics.transformerIsA,
        transformerFluxN: device.physics.transformerFluxN,
        vdgVoltage: device.physics.vdgVoltage,
        vdgSparkHz: device.physics.vdgSparkHz,
        hallCurrent: device.physics.hallCurrent,
        hallFieldT: device.physics.hallFieldT,
        lorentzSledVms: device.physics.lorentzSledVms,
        lorentzCurrentA: device.physics.lorentzCurrentA,
        lorentzFieldT: device.physics.lorentzFieldT,
        lorentzPositionM: device.physics.lorentzPositionM,
        ringHeightM: device.physics.ringHeightM,
        ringCurrentA: device.physics.ringCurrentA,
        ringCouplingK: device.physics.ringCouplingK,
        dropTubeDepthM: device.physics.dropTubeDepthM,
        dropTubeVMps: device.physics.dropTubeVMps,
        dropTubeEddyIA: device.physics.dropTubeEddyIA,
        dropTubeEddyTrailIA: device.physics.dropTubeEddyTrailIA,
        homeSolarPvW: device.physics.homeSolarPvW,
        homeSolarBatteryW: device.physics.homeSolarBatteryW,
        homeSolarLoadW: device.physics.homeSolarLoadW,
        homeSolarGridW: device.physics.homeSolarGridW,
        scooterSolarW: device.physics.scooterSolarW,
        scooterAuxW: device.physics.scooterAuxW,
        scooterGeneratorIndex: device.physics.scooterGeneratorIndex,
        scooterBatteryW: device.physics.scooterBatteryW,
        scooterMotorW: device.physics.scooterMotorW,
        simClock: viz.simClock,
        speedMult: speed
      });
      if (device.id === 'kelvin') {
        // What landed, back to the plant — while the bench is in focus, as on
        // WebGPU (docs/FLUIDS.md → Kelvin). Elsewhere it is "not measured".
        if (viz.currentView === 'kelvin' && device.kelvinTally) {
          device.kelvinEfficiency ??= new KelvinEfficiency();
          device.physics.kelvinCollectionEff = device.kelvinEfficiency.update(viz.time, device.kelvinTally.landed, device.kelvinTally.missed);
        } else {
          device.kelvinEfficiency?.reset();
          device.physics.kelvinCollectionEff = null;
        }
      }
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
  const rawDelta = clampFrameDelta((timestamp - viz.lastFrameTime) / 1000);
  viz.lastFrameTime = timestamp;
  const deltaTime = viz.debug.effectiveDelta(rawDelta || 0.016);

  if (timestamp % 500 < 20 && deltaTime > 0) {
    viz.fps = Math.round(1 / (deltaTime || 0.016));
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

  viz._updateHardwareTwin(deltaTime);

  const speedValEl = document.getElementById('speedVal');
  if (speedValEl) speedValEl.textContent = speed.toFixed(2) + '×';

  cameraController.updateCamera(deltaTime);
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

if (device.id === 'seg') {
  const rollers = layoutRollerPositions(
  viz.segLayout,
  viz.time,
  speed,
  viz.segOmega
  );
  meshRenderer.drawSegStructure(viewProj, pos, {
  ...renderOpts,
  frameLevel: viz.segFrameLevel,
  layout: viz.segLayout
  });
  meshRenderer.drawStatorRings(viewProj, pos, renderOpts);
  meshRenderer.drawRollers(viewProj, pos, rollers, viz.time, {
  ...renderOpts,
  corona: device.physics.corona,
  prototypePreset: viz.prototypePreset,
  rings: segLayoutRingsForDraw(viz.segLayout)
  });
} else if (meshDetail !== 'skip') {
  // Overview mesh LOD: skip barely-visible plugin meshes when quality is critical.
  const drawMeshes = meshDetail !== 'proxy' || viz.currentView === device.id;

  if (drawMeshes && (device.id === 'heron' || device.id === 'kelvin' || device.id === 'solar')) {
  meshRenderer.drawAlternateDevice(viewProj, pos, device.id, {
    ...renderOpts,
    heronLayoutPreset: device.id === 'heron' ? viz.heronLayoutPreset : undefined
  });
  } else if (drawMeshes && device.id === 'peltier') {
  meshRenderer.drawPluginDevice(
    viewProj,
    pos,
    buildPeltierMesh(peltierMeshTemps(device.physics), { ir: thermalView }).cylinders(),
    renderOpts
  );
  } else if (drawMeshes && device.id === 'mhd') {
  meshRenderer.drawPluginDevice(
    viewProj,
    pos,
    buildMhdMesh(
      device.physics.mhdFlowU,
      device.physics.mhdBFieldT,
      device.physics.mhdHartmann
    ).cylinders(),
    renderOpts
  );
  } else if (drawMeshes && device.id === 'maglev') {
  const gap = device.physics.maglevGap ?? 0.018;
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildMagLevMesh(gap).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'homopolar') {
  const angle = device.physics.homopolarAngle ?? 0;
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildHomopolarMesh(angle).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'halbach-viz') {
  const config = halbachConfigFromState(device.physics);
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildHalbachVizMesh(config).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'pulse-coil') {
  const travel = device.physics.pulseCoilArmatureM ?? 0;
  const iA = device.physics.pulseCoilCurrentA ?? 0;
  const vCap = device.physics.pulseCoilVCap ?? 0;
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildPulseCoilMesh(travel, iA, vCap).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'transformer') {
  meshRenderer.drawPluginDevice(
    viewProj,
    pos,
    buildTransformerMesh(
      device.physics.transformerIpA,
      device.physics.transformerIsA,
      device.physics.transformerFluxN
    ).cylinders(),
    renderOpts
  );
  } else if (drawMeshes && device.id === 'vdg') {
  const chargeNorm = Math.min(1, (device.physics.vdgVoltage ?? 0) / VDG_V_BREAK);
  const sparkGlow = (device.physics.vdgSparkHz ?? 0) > 0 ? 1 : 0;
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildVdgMesh(chargeNorm, sparkGlow).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'hall') {
  const currentNorm = Math.min(1, (device.physics.hallCurrent ?? 0) / 1.2);
  const fieldNorm = Math.min(1, (device.physics.hallFieldT ?? 0) / 0.65);
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildHallMesh(currentNorm, fieldNorm).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'lorentz-sled') {
  const posNorm = ((device.physics.lorentzPositionM ?? 0) % LORENTZ.railLengthM) / LORENTZ.railLengthM;
  const currentNorm = Math.min(1, Math.abs(device.physics.lorentzCurrentA ?? 0) / LORENTZ.iMaxA);
  const fieldNorm = Math.min(1, (device.physics.lorentzFieldT ?? 0) / LORENTZ.fieldTMax);
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildLorentzSledMesh(posNorm, currentNorm, fieldNorm).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'jumping-ring') {
  const heightNorm = Math.min(1, (device.physics.ringHeightM ?? 0) / RING.poleHeightM);
  const ringNorm = Math.min(1, Math.abs(device.physics.ringCurrentA ?? 0) / RING.iRingMaxA);
  const primaryNorm = Math.min(1, Math.abs(device.physics.ringPrimaryIA ?? 0) / RING.iPrimaryMaxA);
  const kNorm = Math.min(1, (device.physics.ringCouplingK ?? RING.couplingK0) / RING.couplingK0);
  meshRenderer.drawPluginDevice(
    viewProj, pos, buildJumpingRingMesh(heightNorm, ringNorm, primaryNorm, kNorm).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'drop-tube') {
  meshRenderer.drawPluginDevice(
    viewProj, pos, dropTubeMeshFromState(device.physics).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'home-solar') {
  meshRenderer.drawPluginDevice(
    viewProj, pos, homeSolarMeshFromState(device.physics, viz.simClock ?? 0).cylinders(), renderOpts
  );
  } else if (drawMeshes && device.id === 'e-scooter') {
  meshRenderer.drawPluginDevice(
    viewProj, pos, scooterMeshFromState(device.physics, viz.simClock ?? 0).cylinders(), renderOpts
  );
  }

  if (viz.currentView === 'halbach-viz' && device.id === 'halbach-viz' && viz.halbachFieldRenderer) {
  viz.halbachFieldRenderer.draw(
    viewProj,
    pos,
    device.physics.halbachFieldLines,
    device.physics.halbachHeatmap,
    { extent: 3.1, gridSize: 24 }
  );
  }
}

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
