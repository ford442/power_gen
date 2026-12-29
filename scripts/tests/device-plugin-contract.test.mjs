/**
 * The bench contract (src/devices/types.ts → DevicePlugin): a JS-only bench is
 * its catalog row, its plugin and its shader path, and nothing else.
 *
 *   1. A made-up bench, registered here and known to no source file, gets its
 *      particle uniforms, material, pad, seeds, flow parcels, lazy mesh,
 *      effects and CPU particle path from its plugin on both renderers.
 *   2. The files that used to hold a branch per bench hold none.
 *   3. Every catalog bench fills the contract in: a description, a controls
 *      panel that exists, a drawing that loads and stays finite.
 *   4. Every C++ focus plant has its hooks row, and a frame the binary refused
 *      a knob for is left to the JS plant.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ROOT, bundleTs } from '../test-harness.mjs';

globalThis.GPUBufferUsage ??= { MAP_READ: 1, COPY_SRC: 4, COPY_DST: 8, INDEX: 16, VERTEX: 32, UNIFORM: 64, STORAGE: 128 };

const m = await bundleTs({
  contents: `
    import './src/devices/register-plugins';
    export * from './src/devices/device-registry';
    export { deviceDraw, holdDeviceDrawsExcept, loadDeviceDraw, releaseDeviceDraws, PAD_LAYOUT } from './src/devices/device-draw';
    export { DeviceComputeManager } from './src/device-compute';
    export { DeviceUniformManager } from './src/device-uniforms';
    export { DeviceGeometry } from './src/device-geometry';
    export { WebGL2DeviceState } from './src/renderers/webgl2/device-state.js';
    export { stepSimulation } from './src/renderers/webgl2/render.js';
    export { createDevicePhysicsState, stepDevicePhysics } from './src/renderers/shared/device-physics';
    export { applyModePlantToDevices } from './src/session/apply-wasm-plant';
    export { WASM_PLANT_HOOKS } from './src/session/wasm-plant-hooks';
    export { setSimulationSeed } from './src/telemetry/deterministic-rng';
    export { DEVICE_CATALOG, WASM_DEVICE_IDS } from './generated/device-catalog';
  `,
  sourcefile: 'device-plugin-contract-entry.ts'
});

const read = (path) => readFileSync(join(ROOT, path), 'utf8');
const IDS = m.DEVICE_CATALOG.map((d) => d.id);

/** A GPUDevice that keeps what is written to it, as floats. */
function mockDevice() {
  const writes = [];
  return {
    writes,
    createBuffer: ({ size }) => ({ size, destroy() {} }),
    queue: {
      writeBuffer: (buffer, _offset, data) =>
        writes.push([buffer, data instanceof ArrayBuffer ? new Float32Array(data.slice(0)) : Float32Array.from(data)])
    }
  };
}
const written = (device, buffer) => device.writes.filter(([b]) => b === buffer).at(-1)?.[1];
const f32 = (xs) => [...Float32Array.from(xs)];

const SYNTH = 'contract-test-bench';
const ROW = Array.from({ length: 12 }, (_, i) => i / 16);
let draws = 0;
m.registerDevice({
  id: SYNTH,
  modeIndex: 99,
  description: 'A bench no source file has heard of.',
  needsPhysicsState: true,
  defaults: { position: [0, 0, 0], particleCount: 64 },
  material: { glowColor: [0.5, 0.25, 0.125], emission: 0.75 },
  flowPathCount: 7,
  createPhysicsState: () => ({ level: 0 }),
  stepPhysics: (s, dt, drive) => { s.level += dt * drive; },
  particleUniforms: (s, { time, drive }) => [s.level, time, drive, 4],
  seedParticle: (rand) => [rand(), 2, 3],
  loadDraw: async () => {
    draws++;
    return {
      mesh: (s, { time, ir }) => ({ cylinders: () => [[...ROW.slice(0, 9), s?.level ?? 0, time, ir ? 1 : 0]] }),
      updateEffects: (_instance, ctx) => { ctx.pushParticle(1, 2, 3, 4); return true; },
      particlePosition: (idx, phase, time, p) => [idx, phase, time + p[0], p[3] / 8]
    };
  }
});

describe('a JS-only bench is its plugin', () => {
  const plugin = m.getDevicePlugin(SYNTH);
  const config = plugin.defaults;
  const state = () => ({ ...m.createDevicePhysicsState(SYNTH), level: 0.5 });

  it('WebGPU: compute uniforms come from particleUniforms', () => {
    const device = mockDevice();
    const compute = new m.DeviceComputeManager(device, SYNTH, config, { visualizer: { plantDrive: 0.25 } }, {});
    compute.computeUniformBuffer = { size: 48 };
    compute.updateComputeUniforms(3, 99, 64, 1, state(), 0);
    assert.deepEqual([...written(device, compute.computeUniformBuffer)].slice(4, 8), [0.5, 3, 0.25, 4]);
  });

  it('WebGPU: material, boot pad, flow parcels and seeds', async () => {
    const device = mockDevice();
    const visualizer = {};
    const uniforms = new m.DeviceUniformManager(device, SYNTH, config, visualizer);
    await uniforms.setupUniforms();
    assert.deepEqual([...written(device, uniforms.materialUniformBuffer)].slice(3), [0, 0.5, 0.25, 0.125, 0.75]);
    assert.equal(uniforms.gaugeInstanceBuffer ?? null, null, "no core bench's buffers");

    const geometry = new m.DeviceGeometry(device, SYNTH, config, visualizer);
    await geometry.initializeDeviceMesh();
    assert.equal(geometry.meshCylinderCount, m.PAD_LAYOUT.cylinders().length);
    assert.equal(geometry.flowPathCount, 7);

    m.setSimulationSeed(1, false);
    await geometry.setupParticles();
    const gpu = written(device, geometry.particles);
    assert.deepEqual([...gpu].slice(1, 3), [2, 3]);

    // WebGL2 seeds the same picture.
    m.setSimulationSeed(1, false);
    const cpu = new m.WebGL2DeviceState(SYNTH, config, {}).particles;
    for (let i = 0; i < 64; i++) {
      assert.deepEqual([...cpu.subarray(i * 8, i * 8 + 4)], [...gpu.subarray(i * 4, i * 4 + 4)], `particle ${i}`);
    }
  });

  it('loads its drawing once, on first use, then draws and animates', async () => {
    assert.equal(draws, 0, 'nothing above needed the drawing');
    assert.equal(m.getDeviceDraw(SYNTH), null);
    const draw = await m.loadDeviceDraw(plugin);
    assert.equal(m.getDeviceDraw(SYNTH), draw);
    assert.equal(draws, 1);
    assert.deepEqual(draw.mesh(state(), { time: 2, ir: true }).cylinders()[0].slice(9), [0.5, 2, 1]);
    const pushed = [];
    assert.equal(m.runUpdateEffects({ id: SYNTH }, { pushParticle: (...p) => pushed.push(p) }), true);
    assert.deepEqual(pushed, [[1, 2, 3, 4]]);
  });

  it('WebGL2: the frame loop steps its plant and puts its parcels on its path', () => {
    const device = new m.WebGL2DeviceState(SYNTH, config, {});
    const viz = {
      canvas: { width: 100, height: 100 },
      currentView: SYNTH,
      devicesEnabled: { [SYNTH]: true },
      devices: { [SYNTH]: device },
      time: 5,
      simClock: 5,
      session: {
        plantFocus: () => SYNTH,
        stepPlant: () => ({ simSteps: [0.5], replayLocked: false, useWasm: false, drive: 0.5 })
      }
    };
    const phase = device.particles[8 + 3];
    assert.ok(m.stepSimulation(viz, 0.5, 1) >= 64);
    assert.equal(device.physics.level, 0.25);
    assert.deepEqual([...device.particles.subarray(8, 13)], f32([1, phase, 5.25, phase, 0.5]));
  });

  it('a drawing that fails to load is reported once and leaves the pad', async () => {
    const broken = { id: 'broken-bench', loadDraw: () => Promise.reject(new Error('no chunk')) };
    const errors = [];
    const { error } = console;
    console.error = (...args) => errors.push(args);
    try {
      assert.equal(m.deviceDraw(broken), null);
      await new Promise((r) => { setTimeout(r, 0); });
      assert.equal(m.deviceDraw(broken), null);
      await new Promise((r) => { setTimeout(r, 0); });
    } finally {
      console.error = error;
    }
    assert.equal(errors.length, 1);
  });

  it('while a link to one bench is applied, only that bench fetches its drawing', () => {
    const fetched = [];
    const bench = (id) => ({ id, loadDraw: async () => { fetched.push(id); return {}; } });
    const [linked, other] = [bench('linked-bench'), bench('other-bench')];
    m.holdDeviceDrawsExcept('linked-bench');
    try {
      m.deviceDraw(other);
      m.deviceDraw(linked);
      assert.deepEqual(fetched, ['linked-bench']);
    } finally {
      m.releaseDeviceDraws();
    }
    m.deviceDraw(other);
    assert.deepEqual(fetched, ['linked-bench', 'other-bench'], 'released: the next draw fetches');
  });
});

describe('no branch per bench', () => {
  /** Where a new bench used to need one. */
  const FILES = [
    'src/renderers/webgl2/render.js',
    'src/device-compute.ts',
    'src/bench-window-api.ts',
    'src/device-uniforms.ts',
    'src/device-geometry.ts',
    'src/session/apply-wasm-plant.ts'
  ];
  /**
   * What stays: SEG is the operator's own plant, not a bench plant, and the
   * two layout pickers rewrite the info line of the view they belong to.
   */
  const ALLOWED = {
    'src/session/apply-wasm-plant.ts': ["focus === 'seg'", "d.id !== 'seg'"],
    'src/bench-window-api.ts': ["v.currentView === 'seg'", "v.currentView === 'heron'"]
  };
  const ids = IDS.join('|');
  const BRANCH = new RegExp(
    `[\\w.!?]+\\s*[!=]==?\\s*['"](?:${ids})['"]|case\\s+['"](?:${ids})['"]|\\[[^\\]]*['"](?:${ids})['"][^\\]]*\\]\\.includes`, 'g'
  );

  for (const file of FILES) {
    it(file, () => {
      const found = new Set(read(file).match(BRANCH) ?? []);
      for (const ok of ALLOWED[file] ?? []) found.delete(ok);
      assert.deepEqual([...found], [], 'put it on the DevicePlugin (docs/AGENTS.md → Add a bench)');
    });
  }
});

describe('every catalog bench fills the contract in', () => {
  const html = read('src/index.html');

  for (const id of IDS) {
    it(id, async () => {
      const plugin = m.getDevicePlugin(id);
      assert.ok(plugin, 'registered');
      assert.ok(plugin.description?.length > 40, 'description');
      if (plugin.controlsPanelId) assert.match(html, new RegExp(`id="${plugin.controlsPanelId}"`));
      if (id === 'seg') return; // drawn by its own passes

      const state = m.createDevicePhysicsState(id);
      const draw = await m.loadDeviceDraw(plugin);
      assert.ok(draw || plugin.meshLayout, 'a loadDraw or a static meshLayout');
      assert.ok(!(draw && plugin.meshLayout), 'not both: a static mesh would be entry-chunk weight');
      for (let i = 0; i <= 120; i++) {
        m.stepDevicePhysics(state, 1 / 30, 0.7);
        if (i % 40) continue;
        const time = i / 30;
        const p = m.getParticleUniforms({ ...state }, { time, drive: 0.7 });
        assert.equal(p.length, 4);
        assert.ok(p.every(Number.isFinite), `physics0..3 = ${p}`);
        if (!draw) continue;
        for (const row of draw.mesh(state, { time }).cylinders()) {
          assert.equal(row.length, 12);
          assert.ok(row.every(Number.isFinite), `instance ${row}`);
        }
        for (let k = 0; k < 32; k++) {
          const pos = draw.particlePosition(k, (k * 0.618) % 1, time, p);
          assert.ok(pos.length >= 3 && pos.every(Number.isFinite), `parcel ${k}: ${pos}`);
        }
      }
      if (draw) assert.ok(draw.mesh(null, { time: 0 }).cylinders().length > 1, 'draws before the first step');
    });
  }
});

describe('C++ focus plants', () => {
  it('each has a hooks row (SEG is the operator, not a bench plant)', () => {
    assert.deepEqual(Object.keys(m.WASM_PLANT_HOOKS).sort(), m.WASM_DEVICE_IDS.filter((id) => id !== 'seg').sort());
  });

  it('writes the plant back and takes ownership; a refused frame stays with the JS plant', () => {
    const plant = { mode: 'hall', voltage: 1, current: 0.5, fieldT: 0.25, coeff: 2, energyLevel: 0.75 };
    const devices = { hall: { physicsState: { hallFieldT: 0.6, _wasmPlantActive: true } } };
    m.applyModePlantToDevices('hall', devices, plant, true);
    assert.deepEqual(devices.hall.physicsState, { hallFieldT: 0.6, _wasmPlantActive: false });
    m.applyModePlantToDevices('hall', devices, { ...plant, mode: 'vdg' }, false);
    assert.equal(devices.hall.physicsState.hallFieldT, 0.6, "another mode's plant is ignored");
    m.applyModePlantToDevices('hall', devices, plant, false);
    assert.equal(devices.hall.physicsState.hallFieldT, 0.25);
    assert.equal(devices.hall.physicsState._wasmPlantActive, true);
  });
});
