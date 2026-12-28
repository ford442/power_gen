/**
 * test:gpu-golden — the SEG's rings and rollers at the size of their layout.
 *
 * Draws the app's own stator mesh and roller instances through the app's own
 * `segEnhanced` / `segRoller` vertex entry points (the depth-only shadow
 * caster pipelines: same module, same layout, no lighting to set up), looking
 * straight down, and measures the picture: how many separate rings a line out
 * from the centre crosses, where each begins and ends, and that no roller
 * covers a ring. The release blocker this pins drew every ring through the
 * roller scale — one 0.3-unit blob at the centre, with 0 GPU errors.
 *
 * It also pins which way round a mesh must be wound for `cullMode: 'back'` to
 * keep its outside: counter-clockwise seen from outside, as WebGPU's default
 * front face says. Every SEG mesh and every CAD prop follows it (test:props).
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gpuSkip, nodeGpu, readTexture } from '../../lib/node-gpu.mjs';
import { gpuSession } from '../../lib/gpu-app.mjs';

const gpu = await nodeGpu();
const skip = gpuSkip(gpu);
const session = skip ? null : await gpuSession(gpu, { label: 'golden-seg-rings' });
if (session) await session.app.ensureShadowCasterPipelines(session.cache, session.shaders);

const SIZE = 768;
/** Half-height of the view volume, scene units; depth 0 is the top. */
const DEPTH_H = 8;

const buffer = (device, data, usage) => {
  const b = device.createBuffer({ size: Math.ceil(data.byteLength / 4) * 4, usage: usage | GPUBufferUsage.COPY_DST });
  device.queue.writeBuffer(b, 0, data);
  return b;
};

/** Looking down −Y with −Z up the screen: a proper rotation, so it keeps winding. */
function topDown(halfWidth) {
  const m = new Float32Array(16);
  m[0] = 1 / halfWidth; // x → right
  m[9] = -1 / halfWidth; // −z → up
  m[6] = -0.5 / DEPTH_H; // y → depth
  m[14] = 0.5;
  m[15] = 1;
  return m;
}

/** Depth image of one draw: `at(x, z)` is the height seen there, or null. */
async function heights(layout, halfWidth, pipeline, mesh, instances) {
  const { app, device, cache } = session;
  const uniform = (data) => {
    const padded = new Float32Array(1024);
    padded.set(data);
    return { buffer: buffer(device, padded, GPUBufferUsage.UNIFORM) };
  };
  const view = (format, dimension) => device.createTexture({
    size: [4, 4], format, usage: GPUTextureUsage.TEXTURE_BINDING
  }).createView({ dimension });
  const frame = cache.createBindGroup('frame', [
    { binding: 0, resource: uniform(topDown(halfWidth)) },
    { binding: 4, resource: uniform(app.segLayout.packSEGLayoutUniforms(layout)) },
    { binding: 5, resource: uniform([]) },
    { binding: 6, resource: { buffer: buffer(device, new Float32Array(256), GPUBufferUsage.STORAGE) } },
    { binding: 7, resource: view('rgba16float', '2d-array') },
    { binding: 8, resource: device.createSampler({ magFilter: 'linear', minFilter: 'linear' }) },
    { binding: 9, resource: view('depth32float', '2d') },
    { binding: 10, resource: device.createSampler({ compare: 'less' }) },
    { binding: 11, resource: uniform([]) }
  ]);
  const own = cache.createBindGroup('segEnhanced', [
    { binding: 1, resource: { ...uniform([]), size: 256 } },
    { binding: 2, resource: { buffer: buffer(device, instances, GPUBufferUsage.STORAGE) } },
    { binding: 3, resource: uniform([]) }
  ]);
  const target = device.createTexture({
    size: [SIZE, SIZE], format: 'depth32float', usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC
  });
  const enc = device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [],
    depthStencilAttachment: { view: target.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' }
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, frame);
  pass.setBindGroup(1, own, [0]);
  pass.setVertexBuffer(0, buffer(device, mesh.vertices, GPUBufferUsage.VERTEX));
  pass.setIndexBuffer(buffer(device, mesh.indices, GPUBufferUsage.INDEX), 'uint16');
  pass.drawIndexed(mesh.indices.length, instances.length / 12);
  pass.end();
  device.queue.submit([enc.finish()]);
  const { data } = await readTexture(device, target, { bytesPerPixel: 4 });
  const depth = new Float32Array(data.buffer, data.byteOffset, SIZE * SIZE);
  target.destroy();
  const px = (v) => Math.min(SIZE - 1, Math.floor((v / halfWidth * 0.5 + 0.5) * SIZE));
  return {
    depth,
    at(x, z) {
      const d = depth[px(z) * SIZE + px(x)];
      return d >= 1 ? null : (0.5 - d) * 2 * DEPTH_H;
    }
  };
}

/** One instance at the origin: what the stator draw binds. */
const PLACED = new Float32Array([0, 0, 0, 0, 0, 0, 0, 1, 1, 1, 1, 0]);

/** Covered [from, to] spans of r along one direction out from the centre. */
function spans(image, angle, rMax, step) {
  const out = [];
  let from = null;
  for (let r = 0; r <= rMax; r += step) {
    const hit = image.at(Math.cos(angle) * r, Math.sin(angle) * r) !== null;
    if (hit && from === null) from = r;
    if (!hit && from !== null) {
      out.push([from, r]);
      from = null;
    }
  }
  return out;
}

describe('test:gpu-golden — SEG rings and rollers', { skip }, () => {
  for (const preset of ['searl', 'roschin', 'legacy']) {
    it(`${preset}: draws every stator ring at its own radii, clear of the rollers`, async () => {
      const { app, device, cache } = session;
      const layout = app.segLayout.computeSEGLayout(preset, 1);
      const ws = layout.worldScale;
      const half = layout.outerRadiusM * ws * 1.4;
      const texel = (2 * half) / SIZE;
      const stators = await heights(layout, half, cache.pipelines.get('segEnhanced_shadow'), app.buildStatorRingsMesh(layout), PLACED);
      const rollers = await heights(
        layout, half, cache.pipelines.get('segRoller_shadow'), app.buildDetailedRollerMesh(), app.buildAllRollerInstances(0, layout)
      );

      for (let a = 0; a < 16; a++) {
        const rings = spans(stators, (a / 16) * Math.PI * 2 + 0.03, half * 0.98, texel * 0.25);
        assert.equal(rings.length, layout.ringCount, `${preset}: rings crossed at angle ${a}/16 — ${JSON.stringify(rings)}`);
        layout.rings.forEach((ring, i) => {
          assert.ok(Math.abs(rings[i][0] - ring.statorInnerM * ws) < texel * 2, `ring ${i} inner ${rings[i][0]} vs ${ring.statorInnerM * ws}`);
          assert.ok(Math.abs(rings[i][1] - ring.statorOuterM * ws) < texel * 2, `ring ${i} outer ${rings[i][1]} vs ${ring.statorOuterM * ws}`);
        });
      }

      const both = stators.depth.reduce((n, d, i) => n + (d < 1 && rollers.depth[i] < 1 ? 1 : 0), 0);
      assert.equal(both, 0, `${preset}: ${both} px show a roller standing in a stator ring`);

      const instances = app.buildAllRollerInstances(0, layout);
      layout.rings.reduce((first, ring) => {
        for (let i = first; i < first + ring.count; i++) {
          const top = rollers.at(instances[i * 12], instances[i * 12 + 2]);
          assert.ok(top !== null && Math.abs(top - ring.rollerHeightM * ws * 0.5) < 0.03 * ring.rollerHeightM * ws,
            `${preset}: roller ${i} of ring ${ring.index} stands upright, top at ${top}`);
        }
        return first + ring.count;
      }, 0);
      assert.deepEqual(device.uncaptured, []);
    });
  }

  it('back-face culling keeps the outside of a mesh wound counter-clockwise from outside', async () => {
    const { app, device, cache, shaders } = session;
    const layout = app.segLayout.computeSEGLayout('searl', 1);
    const culled = device.createRenderPipeline({
      layout: cache.getPipelineLayout('segEnhanced'),
      vertex: {
        module: cache.shaderModule('seg-enhanced-vert', shaders.segEnhancedVertShader),
        entryPoint: 'main',
        buffers: [{
          arrayStride: 32,
          attributes: [
            { shaderLocation: 0, offset: 0, format: 'float32x3' },
            { shaderLocation: 1, offset: 12, format: 'float32x3' },
            { shaderLocation: 2, offset: 24, format: 'float32x2' }
          ]
        }]
      },
      primitive: { topology: 'triangle-list', cullMode: 'back' },
      depthStencil: { format: 'depth32float', depthWriteEnabled: true, depthCompare: 'less' }
    });
    const mesh = app.buildStatorRingsMesh(layout);
    const reversed = { vertices: mesh.vertices, indices: mesh.indices.slice().reverse() };
    const ring = layout.rings[1];
    const mid = (ring.statorInnerM + ring.statorOuterM) * 0.5 * layout.worldScale;
    const top = ring.statorHeightM * layout.worldScale * 0.5;
    const seen = (await heights(layout, 5, culled, mesh, PLACED)).at(mid, 0);
    const seenReversed = (await heights(layout, 5, culled, reversed, PLACED)).at(mid, 0);
    assert.ok(Math.abs(seen - top) < 1e-3, `the ring's top face shows (${seen}, top ${top})`);
    assert.ok(Math.abs(seenReversed + top) < 1e-3, `wound the other way, only its inside bottom shows (${seenReversed})`);

    // The app's camera keeps handedness too: a CCW triangle on the floor, seen from above.
    const camera = new app.MultiDeviceCamera({ width: 800, height: 600 }, { fov: 45, position: [0, 6, 6], target: [0, 0, 0] }, {});
    const m = camera.getViewProjMatrix();
    const [a, b, c] = [[0, 0, 0], [0, 0, 1], [1, 0, 0]].map(([x, y, z]) => {
      const w = m[3] * x + m[7] * y + m[11] * z + m[15];
      return [(m[0] * x + m[4] * y + m[8] * z + m[12]) / w, (m[1] * x + m[5] * y + m[9] * z + m[13]) / w];
    });
    const area = (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0]);
    assert.ok(area > 0, `counter-clockwise on screen (signed area ${area})`);
    assert.deepEqual(device.uncaptured, []);
  });
});
