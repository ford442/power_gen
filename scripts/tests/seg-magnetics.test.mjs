/**
 * The magnet force between a SEG roller and its rings (ADR-0024):
 * src/physics/seg-magnetics.ts and the table made from it,
 * generated/seg-forces.ts, against magpylib
 * (scripts/reference/seg-forces.py → fixtures/seg-forces-magpylib.json).
 */
import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { ROOT, bundleTs } from '../test-harness.mjs';

const m = await bundleTs({
  contents: `
    export * from './src/physics/seg-magnetics.ts';
    export { computeSEGLayout } from './src/seg-layout.ts';
    export { SEG_FORCE_LAYOUTS } from './generated/seg-forces.ts';
  `,
  sourcefile: 'seg-magnetics-entry.ts'
});
const fixture = JSON.parse(readFileSync(join(ROOT, 'scripts/tests/fixtures/seg-forces-magpylib.json'), 'utf8'));
const close = (a, b, rel, abs, msg) => assert.ok(Math.abs(a - b) <= Math.max(rel * Math.abs(b), abs), `${msg}: ${a} vs ${b}`);

const magnetsOf = Object.fromEntries(Object.keys(fixture.geometry).map((id) => [id, m.segRingMagnets(m.computeSEGLayout(id, 1))]));
const table = Object.fromEntries(m.SEG_FORCE_LAYOUTS.map((l) => [l.id, l]));
/** Table value of the pull inward / the force up at offsets x (out) and z (up). */
const lookUp = ([a0, a1, a2, b0, b1], x, z) => [a0 + x * (a1 + x * a2) + b1 * z * z, -2 * z * (b0 + b1 * x)];

describe('the reference', () => {
  it('was made for the geometry the app has now', () => {
    for (const [id, rings] of Object.entries(fixture.geometry)) {
      rings.forEach((r, i) => {
        for (const part of ['stator', 'roller']) {
          for (const key of Object.keys(r[part])) close(magnetsOf[id][i][part][key], r[part][key], 1e-6, 1e-9, `${id} ring ${i} ${part}.${key}`);
        }
      });
    }
  });
});

describe('the force model', () => {
  const solidBody = (inner, outer, body) => ({ innerM: inner, outerM: outer, heightM: body.heightM, remanenceT: 1.48 });

  it('agrees with magpylib to 0.5 %, layered and solid, at 3, 5 and 10 mm', () => {
    let gaps = 0;
    for (const c of fixture.cases) {
      const own = magnetsOf[c.layout][c.roller];
      const geo = fixture.geometry[c.layout];
      const ring = c.solid ? solidBody(...geo[c.ring].statorSolid, geo[c.ring].stator) : magnetsOf[c.layout][c.ring].stator;
      const roller = c.solid ? solidBody(0, own.rollerRadiusM, own.roller) : own.roller;
      const f = m.rollerForce(m.ringField(ring), roller, own.orbitRadiusM + c.outwardM, c.upM);
      const what = `${c.layout} ring ${c.ring} → roller ${c.roller}${c.solid ? ' solid' : ''} +${1000 * c.outwardM} mm / ${1000 * c.upM} mm`;
      close(f.inward, c.forceN[0], 0.005, 0.05, `${what} inward`);
      close(f.up, c.forceN[1], 0.02, 0.5, `${what} up`);
      if (c.layout === 'searl' && c.ring === c.roller) gaps += [0, 0.002, 0.007].some((g) => Math.abs(g - c.outwardM) < 1e-9) ? 1 : 0;
    }
    assert.ok(gaps >= 9, 'the fixture has no 3 / 5 / 10 mm cases for the Searl rings');
  });

  it('solid magnets: equal ring poles push the inner rollers off, alternating poles hold all three', () => {
    // The issue's table (#305), at the corrected roller sizes.
    const geo = fixture.geometry.searl;
    const net = (sign) => geo.map((r, i) => geo.reduce((sum, _k, k) => {
      const c = fixture.cases.find((x) => x.layout === 'searl' && x.solid && x.ring === k && x.roller === i);
      return sum + c.forceN[0] * ((k - i) % 2 ? sign : 1);
    }, 0) / 1000);
    const [same, alternating] = [net(1), net(-1)];
    [-3.4, -0.3, 18.1].forEach((kN, i) => close(same[i], kN, 0, 0.1, `same, ring ${i}`));
    [34.7, 33.0, 16.2].forEach((kN, i) => close(alternating[i], kN, 0, 0.2, `alternating, ring ${i}`));
  });

  it('a uniform ring has no tangential force, wherever the roller stands', () => {
    const [ring] = magnetsOf.searl;
    for (const angle of [0, 0.4, 2, 5]) {
      const f = m.rollerForce(m.ringField(ring.stator), ring.roller, ring.orbitRadiusM, 0, angle);
      close(f.inward, 1199.56, 1e-3, 0, `inward at ${angle}`);
      assert.ok(Math.abs(f.tangential) < 1e-6 * f.inward, `tangential ${f.tangential}`);
    }
  });

  it('a segmented ring cogs, and the work over one full turn is zero', () => {
    const [ring] = magnetsOf.searl;
    const segments = 4; // coarse: a roller is a third of the ring wide and averages fine ones out
    // Charge on the ring's two faces, strength varying 40 % from segment to segment.
    const { innerM, outerM, heightM, remanenceT } = ring.stator;
    const charges = [];
    for (let i = 0; i < 6; i++) {
      const r = innerM + (outerM - innerM) * (i + 0.5) / 6;
      for (let k = 0; k < 144; k++) {
        const a = (k + 0.5) * 2 * Math.PI / 144;
        const q = remanenceT * (1 + 0.4 * Math.cos(segments * a)) * r * ((outerM - innerM) / 6) * (2 * Math.PI / 144);
        for (const face of [1, -1]) charges.push([r * Math.cos(a), face * heightM / 2, r * Math.sin(a), face * q / (4 * Math.PI)]);
      }
    }
    const field = (x, y, z, out) => {
      out[0] = out[1] = out[2] = 0;
      for (const [cx, cy, cz, q] of charges) {
        const dx = x - cx, dy = y - cy, dz = z - cz;
        const k = q / Math.hypot(dx, dy, dz) ** 3;
        out[0] += k * dx; out[1] += k * dy; out[2] += k * dz;
      }
    };
    const steps = 60;
    let work = 0;
    let peak = 0;
    let inward = 0;
    for (let i = 0; i < steps; i++) {
      const f = m.rollerForce(field, ring.roller, ring.orbitRadiusM, 0, (i + 0.3) * 2 * Math.PI / steps, 6, 24);
      work += f.tangential * ring.orbitRadiusM * 2 * Math.PI / steps;
      peak = Math.max(peak, Math.abs(f.tangential));
      inward += f.inward / steps;
    }
    close(inward, 1199.56, 0.02, 0, 'mean pull');
    assert.ok(peak > 0.005 * inward, `no cogging to test: peak ${peak} N`);
    assert.ok(Math.abs(work) < 1e-6 * peak * ring.orbitRadiusM * 2 * Math.PI, `work ${work} J, peak ${peak} N`);
  });

  it('its own ring centres a roller vertically; an alternating neighbour can outweigh that', () => {
    const magnets = magnetsOf.searl;
    const fields = magnets.map((r) => m.ringField(r.stator));
    magnets.forEach((_r, i) => {
      const { own, even, odd } = m.splitForce(fields, magnets, i, 0, 0.003);
      assert.ok(own.up < 0, `ring ${i}: own ring pushes it further up`);
      assert.ok(even.up + odd.up < 0, `ring ${i}: equal poles`);
      // Weight is about 1–2 kN: the magnets neither carry a roller nor lift it.
      assert.ok(Math.abs(even.up - odd.up) < 0.05 * magnets[i].rollerMassKg * 9.81);
    });
    const inner = m.splitForce(fields, magnets, 0, 0, 0.003);
    assert.ok(inner.even.up - inner.odd.up > 0, 'the alternating inner ring is no longer the exception docs/SEG_GEOMETRY.md names');
  });
});

describe('the lookup table', () => {
  it('gives the reference force at 3, 5 and 10 mm and off height', () => {
    for (const [id, layout] of Object.entries(table)) {
      layout.rings.forEach((ring, i) => {
        // The fixture has the own ring at every offset and its neighbours at none.
        const at = (k, outward, up) => fixture.cases.find((c) => c.layout === id && !c.solid && c.roller === i && c.ring === k
          && Math.abs(c.outwardM - outward) < 1e-9 && Math.abs(c.upM - up) < 1e-9)?.forceN;
        const neighbours = layout.rings.reduce((s, _r, k) => {
          if (k !== i) s[(k - i) % 2 ? 1 : 0] += at(k, 0, 0)[0];
          return s;
        }, [0, 0]);
        const own = at(i, 0, 0)[0];
        close(ring.ownPullN, own, 0.005, 0, `${id} ${i} own`);
        close(lookUp(ring.even, 0, 0)[0], own + neighbours[0], 0.01, 0.01 * own, `${id} ${i} even`);
        close(lookUp(ring.odd, 0, 0)[0], neighbours[1], 0.01, 0.01 * own, `${id} ${i} odd`);
        if (i === 0 && layout.rings.length === 1) {
          for (const c of fixture.cases.filter((x) => x.layout === id)) {
            const [pull, up] = lookUp(ring.even, c.outwardM, c.upM);
            close(pull, c.forceN[0], 0.005, 0, `${id} pull at +${c.outwardM}`);
            close(up, c.forceN[1], 0.05, 1, `${id} up at ${c.upM}`);
          }
        }
      });
    }
  });

  it('follows the model over its whole range, every ring and polarity', () => {
    for (const [id, layout] of Object.entries(table)) {
      const magnets = magnetsOf[id];
      const fields = magnets.map((r) => m.ringField(r.stator));
      layout.rings.forEach((ring, i) => {
        for (const x of [0, 2 / 3, 1.5, 7 / 3].map((g) => g * layout.gapM)) {
          for (const z of [0, 0.7 * layout.gapM]) {
            const split = m.splitForce(fields, magnets, i, x, z);
            for (const part of ['even', 'odd']) {
              const [pull, up] = lookUp(ring[part], x, z);
              close(pull, split[part].inward, 0, 0.005 * ring.ownPullN, `${id} ${i} ${part} pull at ${x}, ${z}`);
              close(up, split[part].up, 0, 0.005 * ring.ownPullN, `${id} ${i} ${part} up at ${x}, ${z}`);
            }
          }
        }
      });
    }
  });
});
