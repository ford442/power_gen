/**
 * What only one bench does on the WebGL2 path, keyed by device id: the core
 * four's particle inputs and draw calls, and the Halbach field overlay.
 * render.js looks the bench up here and otherwise treats every bench alike,
 * so a bench whose plugin has a `loadDraw` module needs no row.
 */

/** @typedef {import('./index.js').WebGL2MultiDeviceVisualizer} WebGL2MultiDeviceVisualizer */
/** @typedef {import('./device-state.js').WebGL2DeviceState} WebGL2DeviceState */
/** @typedef {import('./mesh-renderer.js').MeshRenderer} MeshRenderer */

/**
 * @typedef {object} CoreBench
 * @property {(viz: WebGL2MultiDeviceVisualizer, device: WebGL2DeviceState) => boolean} [stepPlant]
 *   Runs instead of the shared JS plant step when it returns true.
 * @property {(viz: WebGL2MultiDeviceVisualizer) => import('../shared/device-physics').StepDevicePhysicsOpts} [plantOpts]
 * @property {(viz: WebGL2MultiDeviceVisualizer, device: WebGL2DeviceState, drive: number) => object} [particleInputs]
 *   Extra `stepParticles` uniforms.
 * @property {(viz: WebGL2MultiDeviceVisualizer, device: WebGL2DeviceState) => void} [afterParticles]
 * @property {boolean} [drawAtAnyLod] Drawn even when the overview LOD skips meshes.
 * @property {(viz: WebGL2MultiDeviceVisualizer, meshes: MeshRenderer, device: WebGL2DeviceState, viewProj: Float32Array, opts: object, speed: number) => void} [drawMesh]
 * @property {(viz: WebGL2MultiDeviceVisualizer, device: WebGL2DeviceState, viewProj: Float32Array) => void} [drawFocusOverlay]
 *   Drawn after the mesh, only while the bench is in focus.
 */

import { getHeronLayout } from '../../heron-layout';
import { kelvinSeedV } from '../shared/device-physics';
import { KelvinEfficiency } from '../../physics/kelvin-dropper';
import { segLayoutRingsForDraw } from '../shared/url-params';
import { segOperator } from '../../seg-operator-state';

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

/** Scene height of the Heron nozzle mouth for the active layout preset (its `flow.apexY`). */
let heronNozzleCache = { preset: '', y: 6.1 };
function heronNozzleY(viz) {
  const preset = viz?.heronLayoutPreset || 'classic';
  if (heronNozzleCache.preset !== preset) heronNozzleCache = { preset, y: getHeronLayout(preset).flow.apexY };
  return heronNozzleCache.y;
}

/** @type {Readonly<Record<string, CoreBench | undefined>>} */
export const CORE_BENCHES = {
  seg: {
    // The operator owns SEG's plant; the bench mirrors it.
    stepPlant(_viz, device) {
      device.physics.segOmega = segOperator.physics.segOmega;
      device.physics.corona = segOperator.physics.corona;
      device.physics.magneticFieldStrength = segOperator.magneticFieldStrength;
      device.physics.energyLevel = segOperator.physics.segOmega;
      return true;
    },
    drawAtAnyLod: true,
    drawMesh(viz, meshes, device, viewProj, opts, speed) {
      const pos = device.config.position;
      const rollers = layoutRollerPositions(viz.segLayout, viz.time, speed, viz.segOmega);
      const assembly = { ...opts, frameLevel: viz.segFrameLevel, layout: viz.segLayout };
      meshes.drawSegStructure(viewProj, pos, assembly);
      meshes.drawStatorRings(viewProj, pos, assembly);
      meshes.drawRollers(viewProj, pos, rollers, viz.time, {
        ...opts,
        corona: device.physics.corona,
        prototypePreset: viz.prototypePreset,
        rings: segLayoutRingsForDraw(viz.segLayout)
      });
    }
  },
  heron: {
    plantOpts: (viz) => ({ heronLayout: viz.heronLayout || undefined }),
    particleInputs: (viz) => ({ heronNozzleY: heronNozzleY(viz) }),
    drawMesh(viz, meshes, device, viewProj, opts) {
      meshes.drawAlternateDevice(viewProj, device.config.position, device.id, {
        ...opts,
        heronLayoutPreset: viz.heronLayoutPreset
      });
    }
  },
  kelvin: {
    particleInputs: (_viz, device, drive) => ({
      kelvinDrive: drive,
      kelvinVolts: device.physics.kelvinV + kelvinSeedV(device.physics),
      kelvinTally: (device.kelvinTally ??= { landed: 0, missed: 0 })
    }),
    afterParticles(viz, device) {
      // What landed, back to the plant — while the bench is in focus, as on
      // WebGPU (docs/FLUIDS.md → Kelvin). Elsewhere it is "not measured".
      if (viz.currentView === device.id && device.kelvinTally) {
        device.kelvinEfficiency ??= new KelvinEfficiency();
        device.physics.kelvinCollectionEff = device.kelvinEfficiency.update(viz.time, device.kelvinTally.landed, device.kelvinTally.missed);
      } else {
        device.kelvinEfficiency?.reset();
        device.physics.kelvinCollectionEff = null;
      }
    },
    drawMesh(viz, meshes, device, viewProj, opts) {
      meshes.drawAlternateDevice(viewProj, device.config.position, device.id, opts);
    }
  },
  solar: {
    drawMesh(viz, meshes, device, viewProj, opts) {
      meshes.drawAlternateDevice(viewProj, device.config.position, device.id, opts);
    }
  },
  'halbach-viz': {
    drawFocusOverlay(viz, device, viewProj) {
      viz.halbachFieldRenderer?.draw(
        viewProj,
        device.config.position,
        device.physics.halbachFieldLines,
        device.physics.halbachHeatmap,
        { extent: 3.1, gridSize: 24 }
      );
    }
  }
};
