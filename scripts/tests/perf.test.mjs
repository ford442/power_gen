/**
 * perf — the arithmetic and the gates of `npm run test:perf` (#281), without a browser:
 * statistics, what a response costs on the wire, the verdicts, the argument parser, and the
 * in-page GPU-object counter run against a fake GPU / GL. The browser run itself is
 * scripts/perf.mjs against a served build (docs/PERFORMANCE.md).
 *
 * Usage: node --test scripts/tests/perf.test.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import vm from 'node:vm';
import { gzipSync } from 'node:zlib';
import {
  PROBES_SOURCE, defaultProfile, duplicateDownloads, fpsVerdict, frameStats, loadVerdict, machineId, median,
  memoryVerdict, percentile, proposeFloors, soakVerdict, wireBytes
} from '../lib/perf-lib.mjs';
import { parseArgs } from '../perf.mjs';

describe('statistics', () => {
  it('percentile interpolates; median of an even set is the middle pair mean', () => {
    assert.equal(percentile([1, 2, 3, 4, 5], 50), 3);
    assert.equal(median([1, 2, 3, 4]), 2.5);
    assert.equal(percentile([10], 95), 10);
    assert.ok(Number.isNaN(percentile([], 50)));
  });
  it('frameStats: 60 fps steady, then one 250 ms hitch', () => {
    const steady = Array.from({ length: 61 }, (_, i) => i * (1000 / 60));
    const s = frameStats(steady);
    assert.equal(s.fps, 60);
    assert.equal(s.longFrames, 0);
    const hitch = [...steady, steady.at(-1) + 250];
    const h = frameStats(hitch);
    assert.equal(h.longFrames, 1);
    assert.equal(h.maxMs, 250);
    assert.ok(h.p99Ms > h.medianMs);
  });
  it('frameStats: too few frames is null, never NaN', () => {
    assert.equal(frameStats([5]).fps, null);
    assert.equal(frameStats([]).p95Ms, null);
  });
});

describe('wireBytes — the same number on any server', () => {
  const js = Buffer.from('const x = 1;\n'.repeat(5000));
  const gz = gzipSync(js).length;
  it('a text body counts as its gzip size, whether the server compressed it or not', () => {
    const plain = wireBytes({ contentType: 'text/javascript', status: 200, body: js, wireBody: js.length, wireHeaders: 200 });
    const served = wireBytes({ contentType: 'text/javascript', status: 200, body: js, wireBody: gz, wireHeaders: 200 });
    assert.equal(plain, served);
    assert.equal(plain, gz + 200);
  });
  it('a binary body counts as the bytes that crossed the wire', () => {
    assert.equal(wireBytes({ contentType: 'model/gltf-binary', status: 200, body: Buffer.alloc(1000, 7), wireBody: 1000, wireHeaders: 100 }), 1100);
    assert.equal(wireBytes({ contentType: 'image/png', status: 200, body: Buffer.alloc(900), wireBody: 900, wireHeaders: 50 }), 950);
  });
  it('a 304 and a cache hit cost their headers only', () => {
    assert.equal(wireBytes({ contentType: 'text/javascript', status: 304, body: null, wireBody: 0, wireHeaders: 180 }), 180);
    assert.equal(wireBytes({ contentType: 'text/javascript', status: 200, body: null, wireBody: 0, wireHeaders: 0 }), 0);
  });
  it('wasm counts as compressible; an unknown type does not', () => {
    const wasm = Buffer.alloc(20000, 1);
    assert.ok(wireBytes({ contentType: 'application/wasm', status: 200, body: wasm, wireBody: wasm.length, wireHeaders: 0 }) < 1000);
    assert.equal(wireBytes({ contentType: '', status: 200, body: wasm, wireBody: wasm.length, wireHeaders: 0 }), 20000);
  });
});

describe('duplicateDownloads', () => {
  it('two full 200s of one URL are a duplicate; a 304, a cache hit and distinct URLs are not', () => {
    const rs = [
      { url: 'a.js', status: 200, wireBody: 10 }, { url: 'a.js', status: 200, wireBody: 10 },
      { url: 'b.js', status: 200, wireBody: 10 }, { url: 'b.js', status: 304, wireBody: 0 },
      { url: 'c.js', status: 200, wireBody: 10 }, { url: 'c.js', status: 200, wireBody: 0 }
    ];
    assert.deepEqual(duplicateDownloads(rs), [{ url: 'a.js', n: 2 }]);
  });
});

describe('loadVerdict', () => {
  const baseline = { transfer: { webgl2: { cold: 350, warm: 6, 'warm-sw': 10 } }, ttff: { m1: { webgl2: { cold: 1000, warm: 900, 'warm-sw': 900 } } } };
  const scenario = (cold, ttff = 1000) => ({ cold: { transferKB: cold, ttffMs: ttff }, warm: { transferKB: 6, ttffMs: 900 }, 'warm-sw': { transferKB: 10, ttffMs: 900 } });
  it('at the baseline: pass; +9 %: pass; +11 %: fail with the numbers in the message', () => {
    assert.equal(loadVerdict({ renderer: 'webgl2', scenario: scenario(350), machine: 'm1' }, baseline).ok, true);
    assert.equal(loadVerdict({ renderer: 'webgl2', scenario: scenario(350 * 1.09), machine: 'm1' }, baseline).ok, true);
    const over = loadVerdict({ renderer: 'webgl2', scenario: scenario(350 * 1.11), machine: 'm1' }, baseline);
    assert.equal(over.ok, false);
    assert.match(over.problems[0], /cold transfer 388\.\d kB > baseline 350 kB \+ 10 %/);
  });
  it('first frame: gated on a machine that has a baseline, +11 % fails', () => {
    assert.equal(loadVerdict({ renderer: 'webgl2', scenario: scenario(350, 1090), machine: 'm1' }, baseline).ok, true);
    const slow = loadVerdict({ renderer: 'webgl2', scenario: scenario(350, 1111), machine: 'm1' }, baseline);
    assert.equal(slow.ok, false);
    assert.match(slow.problems[0], /first frame 1111 ms > baseline 1000 ms/);
  });
  it('first frame on a machine with no baseline is reported as not gated — a note, not a silent pass', () => {
    const v = loadVerdict({ renderer: 'webgl2', scenario: scenario(350, 99999), machine: 'other' }, baseline);
    assert.equal(v.ok, true);
    assert.match(v.notes[0], /not gated: no baseline for machine other/);
  });
  it('no transfer baseline at all is a failure (a gate with nothing to compare is not a gate)', () => {
    const v = loadVerdict({ renderer: 'webgpu', scenario: scenario(350), machine: 'm1' }, baseline);
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /no transfer baseline for webgpu/);
    assert.equal(loadVerdict({ renderer: 'webgl2', scenario: scenario(1), machine: 'm1' }, undefined).ok, false);
  });
});

describe('memoryVerdict', () => {
  const cyc = (heapMB, buffers, textures = 8) => ({ heapBytes: heapMB * 1e6, gpu: { buffers, textures } });
  it('flat heap and equal GPU counts pass; cycle 1 may be bigger', () => {
    const v = memoryVerdict([cyc(30, 280), cyc(26, 300), cyc(26.5, 300), cyc(26.6, 300), cyc(27, 300)]);
    assert.equal(v.ok, true, v.problems.join('; '));
    assert.ok(v.growth > 0 && v.growth < 0.1);
  });
  it('heap +10 % from cycle 2 to 5 fails', () => {
    const v = memoryVerdict([cyc(20, 300), cyc(20, 300), cyc(21, 300), cyc(21.5, 300), cyc(22.1, 300)]);
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /heap after GC grew 10\.\d %/);
  });
  it('one leaked buffer fails, naming the counts', () => {
    const v = memoryVerdict([cyc(20, 300), cyc(20, 300), cyc(20, 300), cyc(20, 301), cyc(20, 301)]);
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /live GPU buffers: 300 after cycle 2, 301 after cycle 5/);
  });
  it('a texture leak fails too; missing counts are a note, not a pass of the GPU half', () => {
    assert.equal(memoryVerdict([cyc(20, 3, 8), cyc(20, 3, 8), cyc(20, 3, 8), cyc(20, 3, 8), cyc(20, 3, 9)]).ok, false);
    const none = memoryVerdict([1, 2, 3, 4, 5].map(() => ({ heapBytes: 1e7, gpu: null })));
    assert.equal(none.ok, true);
    assert.match(none.notes[0], /no GPU object counts/);
  });
  it('too few cycles cannot pass', () => {
    assert.equal(memoryVerdict([cyc(1, 1), cyc(1, 1)]).ok, false);
  });
});

describe('soakVerdict', () => {
  const samples = (f) => Array.from({ length: 30 }, (_, i) => ({ t: i * 60, heapBytes: f(i) * 1e6 }));
  it('a flat heap and no errors passes', () => {
    assert.equal(soakVerdict(samples((i) => 40 + (i % 3) * 0.2), []).ok, true);
  });
  it('a steady climb fails; an early bump during warm-up does not', () => {
    assert.equal(soakVerdict(samples((i) => 40 + i), []).ok, false);
    assert.equal(soakVerdict(samples((i) => (i < 4 ? 20 + i * 5 : 40)), []).ok, true);
  });
  it('any error fails, whatever the heap does', () => {
    const v = soakVerdict(samples(() => 40), ['pageerror boom']);
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /1 error\(s\) during the soak, first: pageerror boom/);
  });
  it('a soak too short to judge says so', () => {
    assert.match(soakVerdict(samples(() => 40).slice(0, 3), []).notes[0], /flatness not judged/);
  });
});

describe('fpsVerdict / floors', () => {
  const views = { overview: { fps: 52 }, seg: { fps: 31 }, heron: { fps: 58 } };
  it('the overview must hold 45 FPS; a stated floor holds a bench', () => {
    assert.equal(fpsVerdict(views, { seg: 30 }).ok, true);
    assert.equal(fpsVerdict({ ...views, overview: { fps: 44.9 } }, undefined).ok, false);
    const v = fpsVerdict(views, { seg: 35 });
    assert.equal(v.ok, false);
    assert.match(v.problems[0], /seg: 31 FPS < floor 35/);
  });
  it('a floor cannot lower the overview below 45', () => {
    assert.equal(fpsVerdict({ overview: { fps: 40 } }, { overview: 30 }).ok, false);
  });
  it('proposeFloors: 80 % of measured, ≤ 60, overview never below 45', () => {
    assert.deepEqual(proposeFloors({ overview: { fps: 50 }, seg: { fps: 31 }, heron: { fps: 144 } }), { overview: 45, seg: 24, heron: 60 });
  });
});

describe('identity', () => {
  it('machineId is stable and short; profile follows the host', () => {
    assert.equal(machineId(), machineId());
    assert.match(machineId(), /^[0-9a-f]{10}$/);
    assert.equal(defaultProfile('http://localhost:4173/'), 'local');
    assert.equal(defaultProfile('https://ford442.github.io/power_gen/preview/'), 'deployed');
  });
});

describe('parseArgs', () => {
  it('needs a URL, and refuses nonsense', () => {
    assert.match(parseArgs([]).error, /--url/);
    assert.match(parseArgs(['--url', 'ftp://x']).error, /http/);
    assert.match(parseArgs(['--url', 'http://x', '--project', 'metal']).error, /webgl2 or webgpu/);
    assert.match(parseArgs(['--url', 'http://x', '--mode', 'load,bogus']).error, /unknown --mode bogus/);
    assert.match(parseArgs(['--url', 'http://x', '--cycles', '2']).error, /--cycles must be ≥ 3/);
    assert.match(parseArgs(['--url', 'http://x', '--runs', 'abc']).error, /--runs/);
  });
  it('defaults: webgl2, load+views+memory, 3 runs, 5 cycles, a trailing slash', () => {
    const { opts } = parseArgs(['--url', 'http://localhost:4173']);
    assert.equal(opts.url, 'http://localhost:4173/');
    assert.deepEqual([opts.project, opts.modes.join(','), opts.runs, opts.cycles, opts.soakMinutes], ['webgl2', 'load,views,memory', 3, 5, 30]);
  });
});

/** A page with a fake WebGPU and WebGL2 for the in-page counter. */
function fakePage() {
  const window = { requestAnimationFrame: (cb) => { window.__queued = cb; return 1; }, currentRenderer: null, multiVisualizer: null };
  class GPUBuffer { destroy() {} }
  class GPUTexture { destroy() {} }
  class GPUDevice { createBuffer() { return new GPUBuffer(); } createTexture() { return new GPUTexture(); } }
  class WebGL2RenderingContext {
    createBuffer() { return {}; } deleteBuffer() {} createTexture() { return {}; } deleteTexture() {}
    createFramebuffer() { return {}; } deleteFramebuffer() {} createRenderbuffer() { return {}; } deleteRenderbuffer() {}
    createVertexArray() { return {}; } deleteVertexArray() {} createProgram() { return {}; } deleteProgram() {}
  }
  const ctx = vm.createContext({ window, GPUBuffer, GPUTexture, GPUDevice, WebGL2RenderingContext, performance: { now: () => 1234 }, FinalizationRegistry: class { register() {} unregister() {} } });
  vm.runInContext(PROBES_SOURCE, ctx);
  return { window, GPUDevice, GPUBuffer, WebGL2RenderingContext, ctx };
}

describe('the in-page probes', () => {
  it('count live WebGPU buffers and textures: create adds, destroy() takes one away, once', () => {
    const { window, GPUDevice } = fakePage();
    const d = new GPUDevice();
    const a = d.createBuffer(); d.createBuffer(); d.createTexture();
    assert.deepEqual({ ...window.__perf.gpu() }.buffers, 2);
    a.destroy(); a.destroy();
    assert.equal(window.__perf.gpu().buffers, 1);
    assert.equal(window.__perf.gpu().textures, 1);
  });
  it('count live WebGL2 objects: delete* takes one away, a second delete of the same object does not', () => {
    const { window, WebGL2RenderingContext } = fakePage();
    const gl = new WebGL2RenderingContext();
    const b = gl.createBuffer(); gl.createBuffer(); const t = gl.createTexture(); gl.createProgram();
    gl.deleteBuffer(b); gl.deleteBuffer(b); gl.deleteTexture(t);
    const live = window.__perf.gpu();
    assert.deepEqual([live.buffers, live.textures, live.programs], [1, 0, 1]);
  });
  it('first frame is the second animation frame after the renderer is up, not before', () => {
    const { window } = fakePage();
    window.requestAnimationFrame(() => {});
    window.__queued(10);
    assert.equal(window.__perf.firstFrame, null, 'renderer not up yet');
    window.currentRenderer = 'webgl2'; window.multiVisualizer = {};
    window.requestAnimationFrame(() => {}); window.__queued(20);
    assert.equal(window.__perf.firstFrame, null, 'the first frame after it came up has not been presented');
    window.requestAnimationFrame(() => {}); window.__queued(30);
    assert.equal(window.__perf.firstFrame, 1234);
    assert.equal(window.__perf.stamps.length, 3);
    window.__perf.mark();
    assert.equal(window.__perf.stamps.length, 0);
  });
});
