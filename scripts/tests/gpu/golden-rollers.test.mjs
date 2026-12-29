/**
 * test:gpu-golden — seg-roller-compute.wgsl vs its CPU twin (#258 §3).
 *
 * The pass is closed-form roller kinematics — orbit angle, no-slip spin
 * quaternion about the vertical, pole tint — as a function of the layout and
 * the per-ring phases `packRingPhases` (src/seg-kinematics.ts) hands it; it
 * integrates nothing (the session does: phase += Ω·dt). Its twin is
 * `buildAllRollerInstances` in src/seg-roller-model.ts, what WebGL2 draws.
 * Run on the app's `rollerCompute` layout with the layout uniforms from
 * `packSEGLayoutUniforms`, read back the instance buffer.
 *
 * Every roller is compared: orbit angle, radius, quaternion, ring index,
 * tint. The tolerance no longer grows with time: the ring phases reach the
 * shader wrapped to [0, 2π) in double precision, so an f32 angle is as exact
 * after a day as after a second (the last case runs at phase 98 765 rad).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gpuSkip, nodeGpu, readBuffer } from '../../lib/node-gpu.mjs';
import { gpuSession } from '../../lib/gpu-app.mjs';

const gpu = await nodeGpu();
const skip = gpuSkip(gpu);
const session = skip ? null : await gpuSession(gpu, { label: 'golden-rollers' });

/** rad: f32 sin / cos of an angle below 2π + 2π. */
const ANGLE_TOL = 2e-5;
const INSTANCE_FLOATS = 12;

const wrap = (a) => Math.atan2(Math.sin(a), Math.cos(a));

async function gpuRollers(layout, { phase, segOmega = 1, speedMult = 1, lab = false }) {
  const { app, device, cache, shaders } = session;
  const pipeline = await cache.ensureRollerComputePipeline(shaders.segRollerComputeShader);
  const instances = device.createBuffer({
    label: 'roller-instances',
    size: layout.maxRollers * INSTANCE_FLOATS * 4,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_SRC
  });
  const uniforms = device.createBuffer({ size: 48, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
  const layoutBuf = device.createBuffer({
    size: app.segLayout.SEG_LAYOUT_UNIFORM_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
  });
  // RollerUniforms, as segUpdateDynamics packs it (devices/core/seg-update.ts).
  const u = new Float32Array(12);
  u.set([speedMult, lab ? 1 : 0, segOmega, 0]);
  app.segKinematics.packRingPhases(phase, layout, u, 4);
  device.queue.writeBuffer(uniforms, 0, u);
  device.queue.writeBuffer(layoutBuf, 0, app.segLayout.packSEGLayoutUniforms(layout));
  const bindGroup = cache.createBindGroup('rollerCompute', [
    { binding: 0, resource: { buffer: instances } },
    { binding: 1, resource: { buffer: uniforms } },
    { binding: 2, resource: { buffer: layoutBuf } }
  ]);
  const enc = device.createCommandEncoder();
  const pass = enc.beginComputePass();
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.dispatchWorkgroups(Math.ceil(layout.maxRollers / 64));
  pass.end();
  device.queue.submit([enc.finish()]);
  return new Float32Array(await readBuffer(device, instances));
}

/** Per-roller comparison of two instance buffers; returns the worst angle error. */
function compare(got, ref, layout, { colors = true } = {}) {
  let worst = 0;
  for (let i = 0; i < layout.totalRollers; i++) {
    const g = got.subarray(i * INSTANCE_FLOATS, (i + 1) * INSTANCE_FLOATS);
    const r = ref.subarray(i * INSTANCE_FLOATS, (i + 1) * INSTANCE_FLOATS);
    const dAngle = Math.abs(wrap(Math.atan2(g[2], g[0]) - Math.atan2(r[2], r[0])));
    worst = Math.max(worst, dAngle);
    assert.ok(dAngle <= ANGLE_TOL, `roller ${i}: orbit angle off by ${dAngle} rad (bound ${ANGLE_TOL})`);
    const radius = Math.hypot(r[0], r[2]);
    assert.ok(Math.abs(Math.hypot(g[0], g[2]) - radius) <= 1e-4 * radius, `roller ${i}: orbit radius ${Math.hypot(g[0], g[2])} vs ${radius}`);
    assert.equal(g[1], 0, `roller ${i}: y`);
    assert.equal(g[3], r[3], `roller ${i}: ring index`);
    // Upright: the spin axis is the vertical, exactly.
    assert.equal(g[4], 0, `roller ${i}: quaternion x`);
    assert.equal(g[6], 0, `roller ${i}: quaternion z`);
    // q and −q are the same rotation; R/r (up to ~11) amplifies the angle error.
    const dot = Math.abs(g[4] * r[4] + g[5] * r[5] + g[6] * r[6] + g[7] * r[7]);
    assert.ok(dot >= 1 - 1e-6, `roller ${i}: spin quaternion differs (|q·q′| = ${dot})`);
    if (colors) {
      for (let c = 8; c < 11; c++) assert.ok(Math.abs(g[c] - r[c]) <= 1e-6, `roller ${i}: tint[${c - 8}] ${g[c]} vs ${r[c]}`);
    }
  }
  return worst;
}

describe('gpu-golden: seg-roller-compute.wgsl vs buildAllRollerInstances', { skip }, () => {
  for (const preset of ['searl', 'roschin', 'legacy']) {
    for (const phase of [0, 1, 7.3, 98765.4321]) {
      it(`${preset} layout, phase ${phase} rad: every roller within ${ANGLE_TOL} rad`, async () => {
        const { app } = session;
        const layout = app.segLayout.computeSEGLayout(preset, 1);
        const got = await gpuRollers(layout, { phase });
        const ref = app.buildAllRollerInstances(phase, layout, { prototypePreset: 'showroom' });
        const worst = compare(got, ref, layout);
        console.log(`  ${layout.totalRollers} rollers, worst orbit-angle error ${worst.toExponential(2)} rad`);
        assert.deepEqual(session.device.uncaptured, [], 'GPU validation errors');
      });
    }
  }

  it('decimated layout (quality 0.3): slots past totalRollers stay untouched', async () => {
    const { app } = session;
    const layout = app.segLayout.computeSEGLayout('searl', 0.3);
    assert.ok(layout.totalRollers < layout.maxRollers);
    const got = await gpuRollers(layout, { phase: 1 });
    compare(got, app.buildAllRollerInstances(1, layout, {}), layout);
    const tail = got.subarray(layout.totalRollers * INSTANCE_FLOATS);
    assert.ok(tail.every((v) => v === 0), 'the pass wrote past totalRollers');
  });

  it('plant ω and the sim-rate slider do not move a roller: only the phase does', async () => {
    const { app } = session;
    const layout = app.segLayout.computeSEGLayout('searl', 1);
    const a = await gpuRollers(layout, { phase: 3, segOmega: 1, speedMult: 1 });
    const b = await gpuRollers(layout, { phase: 3, segOmega: 0, speedMult: 8 });
    for (let i = 0; i < layout.totalRollers; i++) {
      const o = i * INSTANCE_FLOATS;
      for (let c = 0; c < 8; c++) assert.equal(a[o + c], b[o + c], `roller ${i}: float ${c} depends on ω or the sim rate`);
    }
  });

  it('lab preset tint matches the twin', async () => {
    const { app } = session;
    const layout = app.segLayout.computeSEGLayout('roschin', 1);
    const got = await gpuRollers(layout, { phase: 1, lab: true });
    compare(got, app.buildAllRollerInstances(1, layout, { prototypePreset: 'lab' }), layout);
  });
});
