/**
 * vite-plugin-glsl-strip.mjs — drops `//` comments from the WebGL2 renderer's GLSL in the
 * production build (#281: the WebGL2 chunk sits next to its gzip budget).
 *
 * The shaders are JS template literals in `src/renderers/webgl2/*.js`; their comments are for
 * readers of the source, and travel to every visitor otherwise. Only a template literal that
 * contains `#version 300 es` is touched, so no other string is. The text of the comment goes, its
 * line stays: a GLSL compile log quotes `0:42`, and 42 must still be line 42 of the source.
 *
 * Build only (`apply: 'build'`): the dev server serves the file as written.
 */

/** Matches one template literal, escapes included (`\``); the shaders use no `${…}` nesting. */
const TEMPLATE = /`(?:[^`\\]|\\[\s\S])*`/g;
const GLSL_MARK = '#version 300 es';

/** @param {string} code a JS module  @returns {string} the same, GLSL comments gone */
export function stripGlslComments(code) {
  return code.replace(TEMPLATE, (lit) => {
    if (!lit.includes(GLSL_MARK)) return lit;
    return lit.replace(/[ \t]*\/\/[^\n]*/g, '');
  });
}

const WEBGL2_SRC = /[\\/]src[\\/]renderers[\\/]webgl2[\\/][^\\/]+\.js$/;

export default function glslStrip() {
  return {
    name: 'glsl-strip',
    apply: 'build',
    transform(code, id) {
      if (!WEBGL2_SRC.test(id.split('?')[0]) || !code.includes(GLSL_MARK)) return null;
      const out = stripGlslComments(code);
      return out === code ? null : { code: out, map: null };
    }
  };
}
