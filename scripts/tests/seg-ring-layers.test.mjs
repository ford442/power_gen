/**
 * The SEG's layered rings: the table in physics/constants.json (`segLayers`),
 * the mesh and shaders drawn from it, the masses computed from it, and that the
 * text around it keeps documented, assumed, computed and claimed apart.
 *
 * Usage: node --test scripts/tests/seg-ring-layers.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { validateSegLayers } from '../lib/codegen-seg-layers.mjs';
import { ROOT, bundleTs } from '../test-harness.mjs';

const m = await bundleTs({
  contents: [
    "export { computeSEGLayout, computeRollerPositionsXZ, packSEGLayoutUniforms } from './src/seg-layout.ts';",
    "export { buildStatorRingsMesh, statorBands, statorRingExtents } from './src/seg-stator-model.ts';",
    "export * as info from './src/seg-ring-materials.ts';",
    "export { ringCardHtml, ringListHtml } from './src/seg-ring-panel.ts';",
    "export { ROLLER_LAYER_R, poleTintColor } from './src/seg-roller-model.ts';",
    "export { SEG_ROLLER_LAYERS } from './src/ValidatedConstants.ts';",
    "export * as layers from './generated/seg-layers.ts';",
    "export { SEG_LAYER_SOURCES } from './generated/seg-layer-sources.ts';",
    "export { FIELD_SOURCE_CATALOG } from './src/physics/field-bench.ts';",
    "export * as glossary from './src/seg-explainer/seg-glossary.ts';",
    "export { SEG_ANNOTATION_META } from './src/seg-annotations.ts';",
    "export * as glsl from './src/renderers/webgl2/shaders.js';"
  ].join('\n'),
  sourcefile: 'seg-ring-layers-entry.ts'
});
const read = (p) => readFileSync(join(ROOT, p), 'utf8');
const constants = () => JSON.parse(read('physics/constants.json'));
const { SEG_LAYERS, SEG_LAYER_MAGNET, SEG_LAYER_COPPER, ROSCHIN_RING } = m.layers;
const near = (a, b, rel, msg) => assert.ok(Math.abs(a - b) <= Math.abs(b) * rel, `${msg ?? ''} ${a} vs ${b}`);

describe('the layer table', () => {
  it('covers 0–1 without a gap or overlap', () => {
    assert.equal(SEG_LAYERS[0].rInner, 0);
    assert.equal(SEG_LAYERS.at(-1).rOuter, 1);
    SEG_LAYERS.forEach((l, i) => {
      assert.ok(l.rOuter > l.rInner, l.id);
      if (i) assert.equal(l.rInner, SEG_LAYERS[i - 1].rOuter, `${SEG_LAYERS[i - 1].id} → ${l.id}`);
    });
  });
  it('has the patent\'s order, and only the magnet alloy is a magnet', () => {
    assert.deepEqual(SEG_LAYERS.map((l) => l.id), ['neodymium', 'dielectric', 'magnet', 'copper']);
    assert.deepEqual(SEG_LAYERS.map((l) => l.remanenceT !== null), [false, false, true, false]);
    assert.equal(SEG_LAYERS[0].material, 'neodymium metal');
    assert.match(SEG_LAYERS[SEG_LAYER_MAGNET].material, /NdFeB/);
    assert.equal(SEG_LAYERS[SEG_LAYER_COPPER].id, 'copper');
  });
  it('cites a source for every value', () => {
    for (const l of SEG_LAYERS) {
      const keys = ['densityKgM3', 'muR', 'conductivitySm', ...(l.remanenceT === null ? [] : ['remanenceT'])];
      for (const k of keys) assert.ok(m.SEG_LAYER_SOURCES[l.id][k]?.length > 10, `${l.id}.${k}`);
    }
  });
  it('the codegen refuses a table that breaks any of this', () => {
    assert.deepEqual(validateSegLayers(constants()), []);
    const broken = (edit) => { const d = constants(); edit(d.segLayers, d); return validateSegLayers(d); };
    assert.match(broken((s) => { s.layers[1].rInner = 0.31; }).join(), /gap or overlap/);
    assert.match(broken((s) => { s.layers[3].rOuter = 0.9; }).join(), /end at 1/);
    assert.match(broken((s) => { delete s.layers[0].sources.muR; }).join(), /sources\.muR is missing/);
    assert.match(broken((s) => { s.layers[2].remanenceT = 1.2; }).join(), /segMagnet/);
    assert.match(broken((s) => { s.layers[0].remanenceT = 1.48; s.layers[0].sources.remanenceT = 'x'; }).join(), /exactly one layer/);
    assert.match(broken((s) => { s.fractionsAssumed = false; }).join(), /fractionsAssumed/);
  });
  it('is the only one: roller mesh, inertia model and both shader languages read it', () => {
    assert.deepEqual(m.ROLLER_LAYER_R, [0, 0.3, 0.52, 0.74, 1]);
    assert.equal(m.SEG_ROLLER_LAYERS, SEG_LAYERS);
    const wgsl = read('src/shaders/generated/seg-layers.wgsl');
    SEG_LAYERS.slice(0, -1).forEach((l, i) => {
      assert.match(wgsl, new RegExp(`SEG_LAYER_R${i + 1}: f32 = ${l.rOuter};`));
      assert.ok(m.glsl.SEG_LAYER_GLSL.includes(`if (fraction < ${l.rOuter}) return ${i};`));
    });
    const colours = (src) => [...src.matchAll(/vec3f?\(([^)]+)\)/g)].map((x) => x[1].split(',').map(Number));
    assert.deepEqual(colours(wgsl), [...SEG_LAYERS.map((l) => l.capColor.lab), ...SEG_LAYERS.map((l) => l.capColor.showroom)]);
    assert.deepEqual(colours(m.glsl.SEG_LAYER_GLSL), SEG_LAYERS.map((l) => l.capColor.showroom));
    assert.match(read('src/shaders/passes/seg-enhanced-frag.wgsl'), /#include "generated\/seg-layers\.wgsl"/);
    for (const frag of [m.glsl.MESH_FRAG, m.glsl.ROLLER_FRAG]) assert.ok(frag.includes(m.glsl.SEG_LAYER_GLSL));
  });
});

/** layer id → [min r, max r] of the top-face vertices of ring `i`, in metres. */
function topBands(layout, i) {
  const { vertices: v } = m.buildStatorRingsMesh(layout);
  const ring = layout.rings[i];
  const ws = layout.worldScale;
  const out = new Map();
  for (let k = 0; k < v.length; k += 8) {
    const r = Math.hypot(v[k], v[k + 2]) / ws;
    if (v[k + 4] !== 1 || r < ring.statorInnerM - 1e-4 || r > ring.statorOuterM + 1e-4) continue;
    const span = out.get(v[k + 7]) ?? [Infinity, -Infinity];
    out.set(v[k + 7], [Math.min(span[0], r), Math.max(span[1], r)]);
  }
  return out;
}

describe('the stator mesh', () => {
  for (const preset of ['searl', 'legacy']) {
    it(`${preset}: every ring's top face is the four layers, side by side`, () => {
      const layout = m.computeSEGLayout(preset, 1);
      layout.rings.forEach((ring, i) => {
        const bands = topBands(layout, i);
        assert.deepEqual([...bands.keys()].sort(), [0, 1, 2, 3], `ring ${i}`);
        const width = ring.statorOuterM - ring.statorInnerM;
        SEG_LAYERS.forEach((l, id) => {
          near(bands.get(id)[0], ring.statorInnerM + l.rInner * width, 1e-5, `ring ${i} ${l.id} inner`);
          near(bands.get(id)[1], ring.statorInnerM + l.rOuter * width, 1e-5, `ring ${i} ${l.id} outer`);
        });
      });
    });
  }
  it('roschin: one ring, a magnet body in 0.8 mm copper foil, no laminations', () => {
    const layout = m.computeSEGLayout('roschin', 1);
    assert.equal(layout.laminated, false);
    assert.equal(layout.ringCount, 1);
    const bands = topBands(layout, 0);
    assert.deepEqual([...bands.keys()].sort(), [SEG_LAYER_MAGNET, SEG_LAYER_COPPER]);
    near(bands.get(SEG_LAYER_COPPER)[1] - bands.get(SEG_LAYER_COPPER)[0], ROSCHIN_RING.foilThicknessM, 1e-3, 'foil');
    // The outer wall is foil, the bore is bare magnet; nothing else is in the mesh.
    const { vertices: v } = m.buildStatorRingsMesh(layout);
    for (let k = 0; k < v.length; k += 8) {
      assert.ok([SEG_LAYER_MAGNET, SEG_LAYER_COPPER].includes(v[k + 7]));
      if (v[k + 4] === 0) {
        const outward = v[k] * v[k + 3] + v[k + 2] * v[k + 5] > 0;
        assert.equal(v[k + 7], outward ? SEG_LAYER_COPPER : SEG_LAYER_MAGNET);
      }
    }
  });
  it('its rollers have no layers either, and the shader is told', () => {
    const solid = (p) => m.packSEGLayoutUniforms(m.computeSEGLayout(p, 1))[8 + 9];
    assert.deepEqual([solid('searl'), solid('legacy'), solid('roschin')], [0, 0, 1]);
    const layout = m.computeSEGLayout('roschin', 1);
    assert.equal(m.info.ringMaterials(layout, layout.rings[0], 'rollers').layers.length, 2);
  });
  it('every vertex names its ring, whose pole the shaders look up', () => {
    const layout = m.computeSEGLayout('searl', 0.5);
    const { vertices: v } = m.buildStatorRingsMesh(layout);
    const extents = m.statorRingExtents(layout);
    for (let k = 0; k < v.length; k += 8) {
      const { inner, outer } = extents[v[k + 6]];
      const r = Math.hypot(v[k], v[k + 2]);
      assert.ok(r > inner - 1e-5 && r < outer + 1e-5, `r ${r} is not in ring ${v[k + 6]}`);
    }
  });
  it('the layout uniforms carry the ring poles, and the rollers are tinted the other way up', () => {
    const layout = m.computeSEGLayout('searl', 1);
    const poles = (polarity) => [0, 1, 2].map((i) => m.packSEGLayoutUniforms(layout, undefined, polarity)[8 + i * 12 + 10]);
    assert.deepEqual([poles(1), poles(-1)], [[1, -1, 1], [1, 1, 1]]);
    for (const polarity of [1, -1]) {
      for (const preset of ['showroom', 'lab']) {
        const north = poles(polarity).map((_p, i) => m.poleTintColor(i, polarity, preset)[0] > 0.6);
        assert.deepEqual(north, poles(polarity).map((p) => p < 0), `${polarity} ${preset}`);
      }
    }
  });
});

describe('volumes and masses', () => {
  const layered = { laminated: true };
  it('match a hand calculation: ring r 100–200 mm, h 100 mm', () => {
    const ring = { statorInnerM: 0.1, statorOuterM: 0.2, statorHeightM: 0.1 };
    const got = m.info.ringMaterials(layered, ring, 'stator');
    // Band edges 100 / 130 / 152 / 174 / 200 mm; V = π(r₁² − r₀²)h; m = ρV.
    const litres = [2.16770, 1.94904, 2.25315, 3.05489];
    const kg = [15.1891, 2.22191, 17.1239, 27.3718];
    got.layers.forEach((l, i) => {
      near(l.volumeM3 * 1000, litres[i], 1e-4, `${l.name} volume`);
      near(l.massKg, kg[i], 1e-4, `${l.name} mass`);
    });
    near(got.massKg, 61.9067, 1e-4, 'total');
  });
  it('match a hand calculation: two rollers r 100 mm, h 200 mm', () => {
    const ring = { rollerRadiusM: 0.1, rollerHeightM: 0.2, fullCount: 2 };
    const got = m.info.ringMaterials(layered, ring, 'rollers');
    // Per roller π·0.01·0.2 = 6.28319 L, times the ring shares .09 / .1804 / .2772 / .4524.
    const kg = [7.92471, 2.58433, 26.4736, 50.9378];
    got.layers.forEach((l, i) => near(l.massKg, kg[i], 1e-4, l.name));
    near(got.volumeM3, 0.0125664, 1e-4, 'volume');
  });
  it('every preset: the layers fill the ring exactly', () => {
    for (const preset of ['searl', 'roschin', 'legacy']) {
      const layout = m.computeSEGLayout(preset, 1);
      for (const ring of layout.rings) {
        const got = m.info.ringMaterials(layout, ring, 'stator');
        near(got.volumeM3, Math.PI * (ring.statorOuterM ** 2 - ring.statorInnerM ** 2) * ring.statorHeightM, 1e-12, preset);
      }
    }
  });
  it('roschin\'s magnet carries the paper\'s 1 T, not the N52 value', () => {
    const layout = m.computeSEGLayout('roschin', 1);
    assert.deepEqual(m.info.ringMaterials(layout, layout.rings[0], 'stator').layers.map((l) => l.remanenceT), [1, null]);
  });
});

describe('orbit speed', () => {
  it('is on the operator gauge\'s scale, and says how much slower the picture is', () => {
    const layout = m.computeSEGLayout('searl', 1);
    const inner = m.info.ringSpeed(layout, layout.rings[0], 3000, 1);
    near(inner.metresPerSecond, 100 * Math.PI * 0.524473, 1e-5, '3000 rpm at r = 524 mm');
    near(inner.drawnSlowdown, 100 * Math.PI, 1e-9);
    for (const ring of layout.rings) {
      near(m.info.ringSpeed(layout, ring, 3000, 1).metresPerSecond, inner.metresPerSecond, 1e-9, 'the layout keeps v equal');
    }
    assert.equal(m.info.ringSpeed(layout, layout.rings[0], 0, 0).drawnSlowdown, 1);
  });
});

describe('what the pointer is on', () => {
  const layout = m.computeSEGLayout('searl', 1);
  const xz = m.computeRollerPositionsXZ(0, layout);
  const ws = layout.worldScale;
  const down = (r, a) => m.info.pickSegRing(layout, xz, [Math.cos(a) * r * ws, 5, Math.sin(a) * r * ws], [0, -1, 0]);
  it('from above: each ring, each layer', () => {
    layout.rings.forEach((ring, i) => {
      const width = ring.statorOuterM - ring.statorInnerM;
      SEG_LAYERS.forEach((l, layer) => {
        const hit = down(ring.statorInnerM + (l.rInner + l.rOuter) / 2 * width, 1.1);
        assert.deepEqual([hit.ringIndex, hit.part, hit.layer], [i, 'stator', layer]);
      });
    });
  });
  it('a roller, by its own layers', () => {
    const at = (dx) => m.info.pickSegRing(layout, xz, [xz[0] + dx * ws, 5, xz[1]], [0, -1, 0]);
    assert.deepEqual([at(0).part, at(0).ringIndex, at(0).layer], ['rollers', 0, 0]);
    assert.equal(at(layout.rings[0].rollerRadiusM * 0.95).layer, SEG_LAYER_COPPER);
  });
  it('from the side: the nearest thing, never one behind it', () => {
    const hit = m.info.pickSegRing(layout, xz, [xz[90] * 3, 0, xz[91] * 3], [-xz[90], 0, -xz[91]].map((c) => c / Math.hypot(xz[90], xz[91])));
    assert.deepEqual([hit.ringIndex, hit.part], [2, 'rollers']);
  });
  it('nothing, off the machine', () => {
    assert.equal(down(3, 0), null);
    assert.equal(down(0.05, 0), null);
  });
});

describe('what the visitor is told', () => {
  const layout = (p) => m.computeSEGLayout(p, 1);
  it('the hover card: count, gap, size, speed, layers, each with its provenance', () => {
    const html = m.ringCardHtml(layout('searl'), { ringIndex: 2, part: 'stator', layer: 2 });
    assert.match(html, /Outer ring — stator/);
    assert.match(html, /35 <span class="seg-src-badge spec">/);
    assert.match(html, /3 mm <span class="seg-src-badge assumed">/);
    assert.match(html, /<tr class="on">[\s\S]*?Magnet/);
    assert.match(html, /not measurements of a prototype/);
    assert.match(html, /Red is a north pole/);
  });
  it('roschin: the gap is documented, the roller count is ours', () => {
    const html = m.ringCardHtml(layout('roschin'), { ringIndex: 0, part: 'stator', layer: 2 });
    assert.match(html, /12 <span class="seg-src-badge assumed">/);
    assert.match(html, /1 mm <span class="seg-src-badge spec">/);
    assert.doesNotMatch(html, /Dielectric|nylon/i);
  });
  it('the list: sources, where the field lines come from, claims marked as claims', () => {
    const html = m.ringListHtml(layout('searl'));
    assert.match(html, /US 9,871,431 B2/);
    assert.match(html, /titanium/);
    assert.match(html, /Field lines come from the magnet layers of the rings and the rollers/);
    assert.match(html, /Self-running[^<]*weight loss <span class="seg-src-badge claim">/);
    assert.match(html, /each roller opposite to its ring/);
    assert.match(m.FIELD_SOURCE_CATALOG.seg.model, /^The magnet layer of every stator ring and roller/);
  });
  it('the glossary keeps neodymium metal apart from NdFeB, and the stator and gap entries are right', () => {
    const { SEG_GLOSSARY: g, SEG_GLOSSARY_COMPACT, HIGHLIGHT_GLOSSARY } = m.glossary;
    assert.match(g['neodymium-metal'].body, /paramagnetic, not a permanent magnet/);
    assert.match(g.NdFeB.body, /alloy/);
    assert.doesNotMatch(g.stator.body, /wound/i);
    assert.match(g.stator.body, /titanium/);
    assert.match(g['air-gap'].body, /outer edge of the stator/);
    assert.match(g['seg-claims'].body, /None has been independently verified/);
    for (const id of [...SEG_GLOSSARY_COMPACT, ...Object.values(HIGHLIGHT_GLOSSARY)]) assert.ok(g[id], id);
    assert.doesNotMatch(JSON.stringify(m.SEG_ANNOTATION_META), /winding/i);
  });
  it('the tour ends on what the model is not', () => {
    const step = JSON.parse(read('src/seg-explainer/seg-tour.json')).steps.at(-1);
    assert.equal(step.title, 'What this model is not');
    for (const claim of [/runs by itself/, /more energy than it takes in/, /cools/, /weight/, /never independently verified/]) {
      assert.match(step.body, claim);
    }
  });
});
