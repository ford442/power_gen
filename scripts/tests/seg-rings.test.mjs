/**
 * The SEG's concentric stator rings and the rollers around them, per layout
 * preset: the meshes both renderers draw, measured — nothing on screen may
 * overlap, and every ring of the layout is there.
 *
 *  1. Stator mesh: `layout.ringCount` rings on the rollers' plane, each clear of
 *     the rollers it carries and of the ring outside it.
 *  2. Fixed parts (frame, cage, base) stay out of the space the rollers sweep.
 *  3. Winding: outward counter-clockwise, because `segEnhanced` culls back faces.
 *  4. WebGL2: the rings, rollers and frame it draws are those, rebuilt when the
 *     preset changes. (WebGPU's draws: device-draws and gpu/golden-seg-rings.)
 *
 * Usage: node --test scripts/tests/seg-rings.test.mjs
 */
import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

globalThis.GPUBufferUsage ??= { COPY_DST: 8, INDEX: 16, VERTEX: 32 };

const m = await bundleTs({
  contents: [
    "export { computeSEGLayout, REF_ROLLER_RADIUS, REF_ROLLER_HEIGHT } from './src/seg-layout.ts';",
    "export { buildStatorRingsMesh } from './src/seg-stator-model.ts';",
    "export { buildDetailedRollerMesh, computeRollerRotation } from './src/seg-roller-model.ts';",
    "export * as frame from './src/seg-frame-model.ts';",
    "export * as parts from './src/seg-geometry/index.js';",
    "export * as primitives from './src/visualizer/primitives.ts';",
    "export { CORE_BENCHES } from './src/renderers/webgl2/core-benches.js';",
    "export { MeshRenderer } from './src/renderers/webgl2/mesh-renderer.js';"
  ].join('\n'),
  sourcefile: 'seg-rings-entry.ts'
});

const PRESETS = ['searl', 'roschin', 'legacy'];

/** Merged radial [min, max] spans of an 8-float mesh's triangles that reach into [y0, y1]. */
function radialSpans({ vertices, indices }, y0, y1) {
  const spans = [];
  for (let t = 0; t < indices.length; t += 3) {
    const tri = [0, 1, 2].map((k) => indices[t + k] * 8);
    const ys = tri.map((o) => vertices[o + 1]);
    if (Math.max(...ys) < y0 || Math.min(...ys) > y1) continue;
    const rs = tri.map((o) => Math.hypot(vertices[o], vertices[o + 2]));
    spans.push([Math.min(...rs), Math.max(...rs)]);
  }
  spans.sort((a, b) => a[0] - b[0]);
  const out = [];
  for (const s of spans) {
    const last = out[out.length - 1];
    if (last && s[0] <= last[1] + 1e-6) last[1] = Math.max(last[1], s[1]);
    else out.push([...s]);
  }
  return out;
}

/** Radial span and half-height the rollers of each ring fill, from the roller mesh itself. */
function rollerSweeps(layout) {
  const { vertices } = m.buildDetailedRollerMesh();
  let r = 0;
  let h = 0;
  for (let i = 0; i < vertices.length; i += 8) {
    r = Math.max(r, Math.hypot(vertices[i], vertices[i + 2]));
    h = Math.max(h, Math.abs(vertices[i + 1]));
  }
  const ws = layout.worldScale;
  return layout.rings.map((ring) => {
    const reach = (r / m.REF_ROLLER_RADIUS) * ring.rollerRadiusM * ws;
    const orbit = ring.orbitRadiusM * ws;
    return { from: orbit - reach, to: orbit + reach, halfH: (h / m.REF_ROLLER_HEIGHT) * ring.rollerHeightM * ws };
  });
}

/** Triangles whose geometric normal opposes their vertex normals. */
function insideOut({ vertices: v, indices }) {
  let bad = 0;
  for (let t = 0; t < indices.length; t += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => indices[t + k] * 8);
    const e = [0, 1, 2].map((k) => v[b + k] - v[a + k]);
    const f = [0, 1, 2].map((k) => v[c + k] - v[a + k]);
    const g = [e[1] * f[2] - e[2] * f[1], e[2] * f[0] - e[0] * f[2], e[0] * f[1] - e[1] * f[0]];
    if (Math.hypot(...g) < 1e-9) continue;
    const dot = [0, 1, 2].reduce((s, k) => s + g[k] * (v[a + 3 + k] + v[b + 3 + k] + v[c + 3 + k]), 0);
    if (dot <= 0) bad++;
  }
  return bad;
}

/** The CPU arrays a buffer-building generator uploads. */
function uploaded(build, options) {
  const writes = [];
  const device = { createBuffer: () => ({}), queue: { writeBuffer: (_b, _o, data) => writes.push(data) } };
  build(device, options);
  return { vertices: new Float32Array(writes[0].buffer ?? writes[0]), indices: writes[1] };
}

for (const preset of PRESETS) {
  describe(`SEG assembly — ${preset}`, () => {
    const layout = m.computeSEGLayout(preset, 1);
    const sweeps = rollerSweeps(layout);
    const rings = radialSpans(m.buildStatorRingsMesh(layout), -Infinity, Infinity);

    it('draws one stator ring per layout ring, on the rollers\' plane', () => {
      assert.equal(rings.length, layout.ringCount);
      const { vertices } = m.buildStatorRingsMesh(layout);
      const ys = Array.from({ length: vertices.length / 8 }, (_, i) => vertices[i * 8 + 1]);
      assert.ok(Math.abs(Math.max(...ys) + Math.min(...ys)) < 1e-6, 'centred on y = 0, all of them');
      if (preset === 'searl') assert.deepEqual(layout.rings.map((r) => r.count), [10, 25, 35]);
    });

    it('stators and rollers do not overlap', () => {
      sweeps.forEach((roller, i) => {
        assert.ok(rings[i][1] < roller.from, `stator ${i} ends at ${rings[i][1]}, its rollers start at ${roller.from}`);
        if (rings[i + 1]) assert.ok(roller.to < rings[i + 1][0], `rollers ${i} end at ${roller.to}, stator ${i + 1} starts at ${rings[i + 1][0]}`);
      });
    });

    it('nothing fixed stands where the rollers pass', () => {
      const dims = m.frame.computeFrameDimensions(layout);
      const fixed = {
        frame: m.frame.buildStructuralFrameMesh(dims, 'full'),
        cage: m.frame.buildSafetyCageMesh(dims),
        controlBox: m.frame.buildControlBoxMesh(dims),
        base: m.frame.buildSegBaseMesh(dims)
      };
      for (const [name, mesh] of Object.entries(fixed)) {
        assert.equal(insideOut(mesh), 0, `${name} is wound outward`);
        for (const { from, to, halfH } of sweeps) {
          const hit = radialSpans(mesh, -halfH, halfH).find(([a, b]) => a < to && b > from);
          assert.equal(hit, undefined, `${name} at r ${hit} cuts the rollers' r ${from}–${to}`);
        }
      }
      // The open top rim: wider than the rollers, so it does not roof them over.
      assert.ok(dims.topPlateInnerR > sweeps.at(-1).to);
    });

    it('is framed from above, clear of a grazing view', () => {
      const [, y, z] = layout.cameraOffset;
      assert.ok(Math.atan2(y, z) > Math.PI / 5, `camera elevation ${Math.atan2(y, z)} rad`);
    });
  });
}

describe('SEG mesh winding', () => {
  const dims = m.frame.computeFrameDimensions(m.computeSEGLayout('searl', 1));
  const meshes = {
    stators: () => m.buildStatorRingsMesh(m.computeSEGLayout('searl', 1)),
    bench: () => m.frame.buildLabBenchMesh(dims),
    box: () => m.primitives.generateBoxWithUVs(1, 1, 1),
    cylinder: () => m.primitives.generateCylinderWithUVs(1, 1, 12),
    disc: () => m.primitives.generateDiscWithUVs(0.5, 1, 0.2, 12),
    shaft: () => uploaded(m.parts.generateBearingShaft, {}),
    plate: () => uploaded(m.parts.generatePlateWithCutouts, {}),
    stand: () => uploaded(m.parts.generateSupportStand, {}),
    wire: () => uploaded(m.parts.generateWireHarness, { start: [0, 0, 0], end: [1, 0, 0] })
  };
  for (const [name, build] of Object.entries(meshes)) {
    it(`${name} faces outward`, () => assert.equal(insideOut(build()), 0));
  }
});

describe('roller spin', () => {
  it('turns about the vertical: rollers stand on end', () => {
    for (const angle of [0.3, 2, 5]) {
      const [x, , z] = m.computeRollerRotation(angle, 3, 0.3);
      assert.deepEqual([x, z], [0, 0]);
    }
  });
});

/** A WebGL2 context that records what each instanced draw was given. */
function mockGl() {
  const draws = [];
  const deleted = [];
  let array = null;
  let element = null;
  let vao = null;
  let uniforms = {};
  const gl = new Proxy({
    draws, deleted,
    ARRAY_BUFFER: 'array', ELEMENT_ARRAY_BUFFER: 'element',
    createVertexArray: () => ({}), createBuffer: () => ({}), createShader: () => ({}), createProgram: () => ({}),
    getShaderParameter: () => true, getProgramParameter: () => true,
    getUniformLocation: (_p, name) => name,
    bindVertexArray(v) { vao = v; },
    bindBuffer(target, b) {
      if (target === 'array') array = b;
      else { element = b; if (vao) vao.indices = b; }
    },
    bufferData(target, data) {
      const b = target === 'array' ? array : element;
      b.data = data;
      if (target === 'array' && vao) vao.mesh ??= b;
    },
    vertexAttribPointer(slot, _n, _t, _norm, _stride, offset) { if (slot === 2) uniforms.first = offset / 44; },
    uniform1f(name, x) { uniforms[name] = x; },
    drawElementsInstanced(_mode, _count, _type, _off, instances) {
      draws.push({ vertices: vao.mesh.data, indices: vao.indices.data, instances, ...uniforms });
    },
    deleteVertexArray(v) { deleted.push(v); }
  }, { get: (t, k) => (k in t ? t[k] : /^[A-Z0-9_]+$/.test(String(k)) ? String(k) : () => {}) });
  return gl;
}

describe('WebGL2 SEG draw', () => {
  const gl = mockGl();
  const meshes = new m.MeshRenderer(gl);
  const draw = (layout, frameLevel = 'full') => {
    gl.draws.length = 0;
    m.CORE_BENCHES.seg.drawMesh(
      { segLayout: layout, segFrameLevel: frameLevel, time: 1, segOmega: 1, prototypePreset: 'showroom' },
      meshes,
      { config: { position: [0, 0, 0] }, physics: { corona: 0 } },
      new Float32Array(16), {}, 1
    );
    return [...gl.draws];
  };

  for (const preset of PRESETS) {
    it(`${preset}: every stator ring once, each ring's rollers at their own size`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      const draws = draw(layout);
      const rollers = draws.slice(-layout.ringCount);
      const stators = draws.at(-layout.ringCount - 1);
      assert.equal(stators.instances, 1);
      assert.deepEqual(stators.vertices, m.buildStatorRingsMesh(layout).vertices);
      let first = 0;
      layout.rings.forEach((ring, i) => {
        assert.equal(rollers[i].instances, ring.count);
        assert.equal(rollers[i].first, first);
        assert.ok(Math.abs(rollers[i].u_scaleXZ * m.REF_ROLLER_RADIUS - ring.rollerRadiusM * layout.worldScale) < 1e-9);
        assert.ok(Math.abs(rollers[i].u_scaleY * m.REF_ROLLER_HEIGHT - ring.rollerHeightM * layout.worldScale) < 1e-9);
        first += ring.count;
      });
    });
  }

  it('rebuilds on a preset change, frees the old meshes, and otherwise uploads nothing', () => {
    const searl = m.computeSEGLayout('searl', 1);
    const [a] = draw(searl);
    gl.deleted.length = 0;
    assert.equal(draw(searl)[0].vertices, a.vertices, 'same layout, same buffers');
    assert.equal(gl.deleted.length, 0);
    assert.notDeepEqual(draw(m.computeSEGLayout('roschin', 1))[0].vertices, a.vertices);
    assert.equal(gl.deleted.length, 6, 'the stators and five structure meshes');
  });

  it('frame level off leaves the rings and rollers', () => {
    const layout = m.computeSEGLayout('searl', 1);
    assert.equal(draw(layout, 'off').length, 1 + layout.ringCount);
  });
});
