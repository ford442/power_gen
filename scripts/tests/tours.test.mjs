/**
 * Every bench has a guided tour, and every tour is one the player can run.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { ROOT, bundleTs } from '../test-harness.mjs';

const T = await bundleTs({
  contents: `
    export { TOUR_SCRIPTS } from './src/seg-explainer/tour-scripts';
    export { LAB_TOURS } from './src/seg-explainer/seg-tour-player';
    export { SEG_GLOSSARY } from './src/seg-explainer/seg-glossary';
  `,
  sourcefile: 'tours-harness.ts'
});
const BENCHES = JSON.parse(readFileSync(join(ROOT, 'physics/devices.json'), 'utf8')).devices.map((d) => d.id);

describe('guided tours', () => {
  it('every catalog bench has one (the SEG tour is the row with mode null)', () => {
    const covered = T.LAB_TOURS.map((t) => t.mode ?? 'seg').sort();
    assert.deepEqual(covered, [...BENCHES].sort());
  });

  it('keys, window hooks and button ids are unique', () => {
    for (const field of ['key', 'startFn', 'stepFn', 'buttonId']) {
      assert.equal(new Set(T.LAB_TOURS.map((t) => t[field])).size, T.LAB_TOURS.length, field);
    }
  });

  for (const def of T.LAB_TOURS) {
    it(`${def.key}: steps have a title, text, a duration, a camera on its bench and known glossary terms`, () => {
      const script = T.TOUR_SCRIPTS[def.key];
      assert.ok(script, 'script');
      assert.ok(script.steps.length >= 4, 'at least four steps');
      for (const [i, s] of script.steps.entries()) {
        assert.ok(s.title && s.body, `step ${i}: title and body`);
        assert.ok(s.durationSec > 0, `step ${i}: duration`);
        assert.ok(s.camera || s.cameraOffset || s.view, `step ${i}: camera or view`);
        if (def.mode) assert.equal(s.view, def.mode, `step ${i}: view`);
        if (s.glossaryTerm) assert.ok(T.SEG_GLOSSARY[s.glossaryTerm], `step ${i}: glossary ${s.glossaryTerm}`);
      }
    });
  }
});
