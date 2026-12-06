/**
 * glsl-strip — the production build drops comments from the WebGL2 shaders and nothing else.
 * Usage: node --test scripts/tests/glsl-strip.test.mjs
 */
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import glslStrip, { stripGlslComments } from '../vite-plugin-glsl-strip.mjs';
import { ROOT } from '../test-harness.mjs';

const SHADER = '`#version 300 es\nuniform float u_a; // 0=lit, 1=normals\n// whole-line comment\nvoid main() {\n  gl_Position = vec4(0.); // end\n}\n`';

describe('stripGlslComments', () => {
  it('removes the comment text, keeps every line (a GLSL log quotes line numbers)', () => {
    const out = stripGlslComments(`const S = ${SHADER};`);
    assert.ok(!out.includes('//'), out);
    assert.equal(out.split('\n').length, `const S = ${SHADER};`.split('\n').length);
    assert.ok(out.includes('uniform float u_a;') && out.includes('gl_Position = vec4(0.);'));
  });
  it('leaves a template literal that is not GLSL, and a // in plain JS, alone', () => {
    const src = 'const url = `https://example.com/x`; // keep\nconst t = `a // b`;';
    assert.equal(stripGlslComments(src), src);
  });
  it('handles an escaped backtick inside the shader text', () => {
    const src = 'const S = `#version 300 es\n// IR view (\\`?thermal=1\\`): the ramp\nvoid main() {}\n`; const after = 1; // js comment';
    const out = stripGlslComments(src);
    assert.ok(!out.includes('IR view'), out);
    assert.ok(out.endsWith('// js comment'), 'code after the literal is untouched');
  });
  it('is idempotent', () => {
    const once = stripGlslComments(SHADER);
    assert.equal(stripGlslComments(once), once);
  });
});

describe('the plugin', () => {
  const plugin = glslStrip();
  it('is build-only and only looks at the WebGL2 renderer sources', () => {
    assert.equal(plugin.apply, 'build');
    assert.equal(plugin.transform(`x = ${SHADER}`, '/repo/src/shaders/other.js'), null);
    assert.equal(plugin.transform(`x = ${SHADER}`, '/repo/src/renderers/webgl2/shaders.js?v=1')?.code.includes('//'), false);
  });
  it('every shipped WebGL2 shader still has its #version line and braces balanced after stripping', () => {
    const dir = join(ROOT, 'src/renderers/webgl2');
    let checked = 0;
    for (const f of readdirSync(dir).filter((n) => n.endsWith('.js'))) {
      const code = readFileSync(join(dir, f), 'utf8');
      for (const lit of stripGlslComments(code).match(/`(?:[^`\\]|\\[\s\S])*`/g) ?? []) {
        if (!lit.includes('#version 300 es')) continue;
        checked++;
        const body = lit.replace(/\$\{[^}]*\}/g, '');
        assert.equal((body.match(/\{/g) ?? []).length, (body.match(/\}/g) ?? []).length, `${f}: unbalanced braces`);
        assert.ok(!/\/\/[^\n]*$/m.test(body), `${f}: a comment survived`);
      }
    }
    assert.ok(checked >= 10, `only ${checked} shaders found`);
  });
});
