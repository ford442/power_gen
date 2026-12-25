/**
 * test:gpu-golden — anti-aliasing on a real GPU (docs/LIGHTING_RIG.md →
 * Anti-aliasing): FXAA, the TAA resolve with its jittered input, and the
 * shade pass that moves SSAO / contact shadow / SSR ahead of the resolve.
 *
 * The pictures are drawn on the CPU so the right answer is known: a slanted
 * half-plane sampled once per pixel (what the scene pass gives) against its
 * exact pixel coverage (what an anti-aliased edge is).
 *
 *   FXAA         a slanted edge gets closer to its coverage; film grain and
 *                a gradient pass through untouched, an axis-aligned edge
 *                softens by a few percent at most
 *   TAA          one jitter cycle on a still scene resolves the edge to its
 *                coverage and then holds still; without jitter it cannot; a
 *                thin line keeps its brightness; a moving block leaves no
 *                trail; a reset shows the current frame
 *   scene-shade  shading before the composite gives the composite's picture
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { gpuSkip, nodeGpu, readTexture } from '../../lib/node-gpu.mjs';
import { gpuSession, halfToFloat, maxAbsDiff } from '../../lib/gpu-app.mjs';

const gpu = await nodeGpu();
const skip = gpuSkip(gpu);
// Top level: nodeDevice() destroys the device when the enclosing scope ends.
// `features: []` makes the scene rgba16float, which the CPU can write.
const session = skip ? null : await gpuSession(gpu, { label: 'golden-aa', features: [] });

const W = 96, H = 64;
const T = globalThis.GPUTextureUsage;

/** 0..1 grey → rgba16float texels. */
const toHalf = (() => {
  const f = new Float32Array(1), u = new Uint32Array(f.buffer);
  return (v) => {
    f[0] = v;
    const x = u[0], e = (x >> 23) & 0xff, sign = (x >> 16) & 0x8000;
    if (e <= 112) return sign;
    return sign | ((e - 112) << 10) | ((x >> 13) & 0x3ff);
  };
})();

function sceneTexture(grey, format = 'rgba16float') {
  const { device } = session;
  const texture = device.createTexture({ size: [W, H], format, usage: T.TEXTURE_BINDING | T.COPY_DST | T.COPY_SRC | T.RENDER_ATTACHMENT });
  const wide = format === 'rgba16float';
  const data = wide ? new Uint16Array(W * H * 4) : new Uint8Array(W * H * 4);
  for (let i = 0; i < W * H; i++) {
    const v = wide ? toHalf(grey[i]) : Math.round(grey[i] * 255);
    data.fill(v, i * 4, i * 4 + 3);
    data[i * 4 + 3] = wide ? toHalf(1) : 255;
  }
  device.queue.writeTexture({ texture }, data, { bytesPerRow: W * (wide ? 8 : 4) }, [W, H]);
  return texture;
}

/** A pass's target as one grey value per pixel (its red channel… all three are equal here). */
async function readGrey(texture) {
  const wide = texture.format === 'rgba16float';
  const { data } = await readTexture(session.device, texture, { bytesPerPixel: wide ? 8 : 4 });
  const v = wide ? halfToFloat(data) : Float32Array.from(data, (b) => b / 255);
  return Float32Array.from({ length: W * H }, (_, i) => v[i * 4 + 1]);
}

const linear = skip ? null : session.device.createSampler({ magFilter: 'linear', minFilter: 'linear' });

function fullscreen(pipeline, bindGroup, target, loadOp = 'clear') {
  const enc = session.device.createCommandEncoder();
  const pass = enc.beginRenderPass({
    colorAttachments: [{ view: target.createView(), clearValue: { r: 0, g: 0, b: 0, a: 1 }, loadOp, storeOp: 'store' }]
  });
  pass.setPipeline(pipeline);
  pass.setBindGroup(0, bindGroup);
  pass.draw(3);
  pass.end();
  session.device.queue.submit([enc.finish()]);
}

const rms = (a, b, use = () => true) => {
  let sum = 0, n = 0;
  for (let i = 0; i < a.length; i++) if (use(i)) { sum += (a[i] - b[i]) ** 2; n++; }
  return Math.sqrt(sum / Math.max(n, 1));
};

// ── The slanted half-plane ─────────────────────────────────────────────────
const LO = 0.15, HI = 0.85;
/** Bright below the line y = 20 + 0.27 x (pixels, y down). */
const lit = (x, y) => (y > 20 + 0.27 * x ? HI : LO);
/** One sample per pixel, the scene moved by (jx, jy) pixels. */
const sampled = (fn, jx = 0, jy = 0) => Float32Array.from({ length: W * H }, (_, i) => fn((i % W) + 0.5 - jx, Math.floor(i / W) + 0.5 - jy));
/** The pixel's average over 16 × 16 samples. */
function coverage(fn) {
  const out = new Float32Array(W * H);
  for (let s = 0; s < 256; s++) {
    const px = sampled(fn, 0.5 - ((s % 16) + 0.5) / 16, 0.5 - (Math.floor(s / 16) + 0.5) / 16);
    for (let i = 0; i < out.length; i++) out[i] += px[i] / 256;
  }
  return out;
}
/**
 * The space the resolve averages in: tonemapped, so a pixel half covered by a
 * bright surface ends half way for the eye, not half way in linear light.
 */
const tonemap = (v) => v / (1 + v);
const isEdge = (truth) => (i) => truth[i] > LO + 1e-3 && truth[i] < HI - 1e-3;

describe('FXAA', { skip }, () => {
  async function fxaa(grey) {
    const { app, device, cache, shaders } = session;
    const pipelines = await app.ensureFxaaPipelines(cache, shaders);
    const src = sceneTexture(grey, 'bgra8unorm');
    const dst = device.createTexture({ size: [W, H], format: cache.colorTargets.canvasFormat, usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
    fullscreen(pipelines.fxaa, cache.createBindGroup('fxaa', [
      { binding: 0, resource: src.createView() }, { binding: 1, resource: linear }
    ], 'test-fxaa'), dst);
    return { input: await readGrey(src), output: await readGrey(dst) };
  }

  it('brings a slanted edge closer to its coverage', async () => {
    const truth = coverage(lit);
    const { input, output } = await fxaa(sampled(lit));
    const before = rms(input, truth, isEdge(truth)), after = rms(output, truth, isEdge(truth));
    console.log(`  edge error ${before.toFixed(3)} → ${after.toFixed(3)}`);
    assert.ok(after < before * 0.55, `error ${before} → ${after}`);
    assert.ok(maxAbsDiff(output, truth).max < 0.45, 'no pixel ends up on the wrong side of the edge');
  });

  it('leaves grain, gradients and axis-aligned edges alone', async () => {
    let seed = 7;
    const noise = () => ((seed = (seed * 16807) % 2147483647) / 2147483647 - 0.5) * 0.028;
    const straight = 0.05 * (HI - LO);
    for (const [name, image, tolerance] of [
      ['film grain at its strongest preset', Float32Array.from({ length: W * H }, () => 0.5 + noise()), 0],
      ['a gradient', sampled((x, y) => 0.1 + 0.8 * (x + y) / (W + H)), 0],
      ['a vertical edge', sampled((x) => (x > 40 ? HI : LO)), straight],
      ['a horizontal edge', sampled((_x, y) => (y > 30 ? HI : LO)), straight]
    ]) {
      const { input, output } = await fxaa(image);
      const { max, at } = maxAbsDiff(input, output);
      assert.ok(max <= tolerance, `${name}: changed by ${max} at ${at % W},${Math.floor(at / W)}`);
    }
  });
});

describe('TAA resolve', { skip }, () => {
  const IDENTITY = new Float32Array([1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1, 0, 0, 0, 0, 1]);
  /** Runs the app's pipeline over a list of images, feeding each output back as history. */
  async function makeTaa() {
    const { app, device, cache, shaders } = session;
    const pipeline = await app.ensureTaaResolvePipeline(cache, shaders);
    const depth = device.createTexture({ size: [W, H], format: cache.depthFormat, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    const enc = device.createCommandEncoder();
    enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthClearValue: 0.5, depthLoadOp: 'clear', depthStoreOp: 'store' } }).end();
    device.queue.submit([enc.finish()]);
    const params = device.createBuffer({ size: app.TAA_PARAMS_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    let history = null;
    return {
      step(grey) {
        const data = new Float32Array(app.TAA_PARAMS_BYTES / 4);
        data.set(IDENTITY, 0);
        data.set(IDENTITY, 16);
        data.set([1 / W, 1 / H, app.TAA_HISTORY_WEIGHT, history ? 1 : 0], 32);
        device.queue.writeBuffer(params, 0, data);
        const scene = sceneTexture(grey);
        const out = device.createTexture({ size: [W, H], format: app.TAA_FORMAT, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING | T.COPY_SRC });
        fullscreen(pipeline, cache.createBindGroup('taaResolve', [
          { binding: 0, resource: scene.createView() }, { binding: 1, resource: (history ?? scene).createView() },
          { binding: 2, resource: linear }, { binding: 3, resource: depth.createView({ aspect: 'depth-only' }) },
          { binding: 4, resource: { buffer: params } }
        ], 'test-taa'), out);
        history = out;
      },
      read: () => readGrey(history)
    };
  }
  const SEQ = skip ? null : session.app.TAA_JITTER_SEQUENCE;
  const N = SEQ ? SEQ.length / 2 : 0;
  const jittered = (fn, k) => sampled(fn, SEQ[(k % N) * 2], SEQ[(k % N) * 2 + 1]);

  const seen = (img) => img.map(tonemap);
  /** `cycles` jitter cycles to settle, then one more recorded: the frames and each pixel's swing. */
  async function settle(fn, cycles = 3) {
    const taa = await makeTaa();
    for (let k = 0; k < N * cycles; k++) taa.step(jittered(fn, k));
    const frames = [];
    for (let k = 0; k < N; k++) { taa.step(jittered(fn, k)); frames.push(seen(await taa.read())); }
    const swing = frames[0].map((_, i) => {
      const values = frames.map((f) => f[i]);
      return Math.max(...values) - Math.min(...values);
    });
    return { frames, swing };
  }

  it('jitter resolves a still edge to its coverage, and holds it still', async () => {
    const truth = coverage((x, y) => tonemap(lit(x, y)));
    const edge = (i) => truth[i] > tonemap(LO) + 1e-4 && truth[i] < tonemap(HI) - 1e-4;
    const plain = await makeTaa();
    for (let k = 0; k < N * 3; k++) plain.step(sampled(lit));
    const aliased = rms(seen(sampled(lit)), truth, edge);
    const unjittered = rms(seen(await plain.read()), truth, edge);
    const { frames, swing } = await settle(lit);
    const worst = Math.max(...frames.map((f) => rms(f, truth, edge)));
    const flicker = Math.max(...swing) / (tonemap(HI) - tonemap(LO));
    console.log(`  edge error: aliased ${aliased.toFixed(3)}, TAA unjittered ${unjittered.toFixed(3)}, jittered ≤ ${worst.toFixed(3)}; swing ${(flicker * 100).toFixed(1)} % of the edge`);
    assert.ok(worst < aliased * 0.3, `resolved to ${worst} of ${aliased}`);
    assert.ok(unjittered > aliased * 0.9, 'without jitter the history holds nothing the frame does not');
    assert.ok(flicker < 0.25, `a still edge swings by ${flicker} of its contrast over a jitter cycle`);
  });

  it('a one-pixel line keeps its brightness', async () => {
    const line = (x, y) => (Math.abs(y - (30.2 + 0.13 * x)) < 0.5 ? HI : LO);
    const truth = coverage((x, y) => tonemap(line(x, y)));
    const { frames, swing } = await settle(line);
    const energy = (v) => v.reduce((s, x) => s + x - tonemap(LO), 0);
    const kept = frames.map((f) => energy(f) / energy(truth));
    const flicker = Math.max(...swing) / (tonemap(HI) - tonemap(LO));
    console.log(`  line keeps ${(Math.min(...kept) * 100).toFixed(1)}–${(Math.max(...kept) * 100).toFixed(1)} % of its light, swing ${(flicker * 100).toFixed(1)} %`);
    assert.ok(Math.min(...kept) > 0.9 && Math.max(...kept) < 1.1, `kept ${kept}`);
    assert.ok(flicker < 0.25, `the line swings by ${flicker} of its contrast`);
  });

  it('a block moving 3 px a frame leaves no trail', async () => {
    const block = (k) => (x, y) => (x > 6 + 3 * k && x < 26 + 3 * k && y > 20 && y < 44 ? HI : LO);
    const taa = await makeTaa();
    const FRAMES = 18;
    for (let k = 0; k < N * 2; k++) taa.step(jittered(block(0), k));
    for (let k = 1; k <= FRAMES; k++) taa.step(jittered(block(k), k));
    const img = await taa.read();
    // Two pixels clear of the block: everything it moved over is background again.
    let trail = 0;
    for (let y = 2; y < H - 2; y++) {
      for (let x = 2; x < 6 + 3 * FRAMES - 2; x++) trail = Math.max(trail, Math.abs(img[y * W + x] - LO));
    }
    console.log(`  brightest trail pixel ${trail.toFixed(3)} (block ${(HI - LO).toFixed(2)} above the background)`);
    assert.ok(trail < 0.02 * (HI - LO), `trail of ${trail}`);
    // Inside it: no hole where the background was when it arrived.
    let hole = 0;
    for (let y = 23; y < 42; y++) {
      for (let x = 6 + 3 * FRAMES + 2; x < 26 + 3 * FRAMES - 2; x++) hole = Math.max(hole, Math.abs(img[y * W + x] - HI));
    }
    assert.ok(hole < 0.02 * (HI - LO), `the block is short of its own colour by ${hole}`);
  });

  it('without a valid history the current frame passes through', async () => {
    const taa = await makeTaa();
    const image = sampled(lit);
    taa.step(image);
    assert.ok(maxAbsDiff(await taa.read(), image).max < 1e-3);
  });
});

describe('scene-shade', { skip }, () => {
  it('shade + composite = the composite that shades itself', async () => {
    const { app, device, cache, shaders } = session;
    await cache.ensureBloomPipelines(shaders);
    const shadePipeline = await app.ensureSceneShadePipeline(cache, shaders);
    const composite = cache.getPipeline('bloomComposite');

    // Depth with steps (creases, occlusion) from near to the far plane.
    const depthOf = (x, y) => (y < 12 ? 1 : 0.4 + 0.5 * (x / W) + (((x >> 3) + (y >> 3)) % 2 ? 0.02 : 0));
    const module = device.createShaderModule({
      code: `
        @vertex fn v(@builtin(vertex_index) i: u32) -> @builtin(position) vec4f {
          var p = array<vec2f, 3>(vec2f(-1.0, -1.0), vec2f(3.0, -1.0), vec2f(-1.0, 3.0));
          return vec4f(p[i], 0.0, 1.0);
        }
        @group(0) @binding(0) var t: texture_2d<f32>;
        @fragment fn f(@builtin(position) p: vec4f) -> @builtin(frag_depth) f32 { return textureLoad(t, vec2i(p.xy), 0).r; }`
    });
    const depthPipeline = device.createRenderPipeline({
      layout: 'auto', vertex: { module }, fragment: { module, targets: [] },
      depthStencil: { format: cache.depthFormat, depthWriteEnabled: true, depthCompare: 'always' }
    });
    const depthSrc = device.createTexture({ size: [W, H], format: 'r32float', usage: T.TEXTURE_BINDING | T.COPY_DST });
    device.queue.writeTexture({ texture: depthSrc }, Float32Array.from({ length: W * H }, (_, i) => depthOf(i % W, Math.floor(i / W))), { bytesPerRow: W * 4 }, [W, H]);
    const depth = device.createTexture({ size: [W, H], format: cache.depthFormat, usage: T.RENDER_ATTACHMENT | T.TEXTURE_BINDING });
    const enc = device.createCommandEncoder();
    const pass = enc.beginRenderPass({ colorAttachments: [], depthStencilAttachment: { view: depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'store' } });
    pass.setPipeline(depthPipeline);
    pass.setBindGroup(0, device.createBindGroup({ layout: depthPipeline.getBindGroupLayout(0), entries: [{ binding: 0, resource: depthSrc.createView() }] }));
    pass.draw(3);
    pass.end();
    device.queue.submit([enc.finish()]);
    const depthView = depth.createView({ aspect: 'depth-only' });

    const picture = sampled((x, y) => 0.2 + 0.9 * (x / W) * (y / H));
    const reflection = sceneTexture(sampled((x) => 0.3 * (x / W)));
    const black = sceneTexture(new Float32Array(W * H));

    for (const look of ['studio', 'lab', 'drama']) {
      const preset = app.getLightingPreset(look);
      const params = device.createBuffer({ size: app.POST_UNIFORM_FLOATS * 4, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
      // Chromatic aberration samples the scene off-centre, where the two orders
      // differ by a pixel's shading; it is not what this compares.
      const post = { ...preset, post: { ...preset.post, aberration: 0 } };
      const upload = (preShaded) => device.queue.writeBuffer(params, 0, app.packPostUniforms({
        width: W, height: H, preset: post, ssrEnabled: true, bloomChainLevels: 1, outputTransfer: 2, preShaded
      }));
      const compose = async (scene) => {
        const out = device.createTexture({ size: [W, H], format: cache.colorTargets.canvasFormat, usage: T.RENDER_ATTACHMENT | T.COPY_SRC });
        const { composite: toUnorm } = await app.ensureFxaaPipelines(cache, shaders);
        assert.ok(composite && toUnorm);
        fullscreen(toUnorm, cache.createBindGroup('bloomComposite', [
          { binding: 0, resource: scene.createView() }, { binding: 1, resource: black.createView() },
          { binding: 2, resource: linear }, { binding: 3, resource: { buffer: params } },
          { binding: 4, resource: depthView }, { binding: 5, resource: black.createView() },
          { binding: 6, resource: reflection.createView() }
        ], 'test-composite'), out);
        return readGrey(out);
      };
      upload(false);
      const direct = await compose(sceneTexture(picture));

      upload(true);
      const scene = sceneTexture(picture);
      fullscreen(shadePipeline, cache.createBindGroup('sceneShade', [
        { binding: 0, resource: { buffer: params } }, { binding: 1, resource: depthView },
        { binding: 2, resource: reflection.createView() }, { binding: 3, resource: linear }
      ], 'test-shade'), scene, 'load');
      const staged = await compose(scene);

      const unshaded = await (async () => { upload(true); return compose(sceneTexture(picture)); })();
      const { max, at } = maxAbsDiff(direct, staged);
      assert.ok(max <= 1.5 / 255, `${look}: differs by ${(max * 255).toFixed(1)}/255 at ${at % W},${Math.floor(at / W)}`);
      assert.ok(maxAbsDiff(unshaded, staged).max > 0.02, `${look}: the shade pass did something`);
    }
    assert.deepEqual(device.uncaptured, [], 'device errors');
  });
});
