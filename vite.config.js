import { defineConfig } from 'vite'
import wgslInclude from './src/shaders/vite-plugin-wgsl-include.js'
import precache from './scripts/vite-plugin-precache.mjs'
import buildStamp from './scripts/vite-plugin-build-stamp.mjs'
import glslStrip from './scripts/vite-plugin-glsl-strip.mjs'
import { simCoreSourceHash } from './scripts/sim-core-source-hash.mjs'

// Relative base works on GitHub Pages (/power_gen/) and Contabo (/powergen/)
// without hard-coding a deploy path. Override: VITE_BASE_PATH=/custom/ npm run build
const base = process.env.VITE_BASE_PATH || './'

/**
 * The bench drawings (`DevicePlugin.loadDraw`) share one lazy chunk. The
 * overview draws about ten benches at once, and a chunk each cost ten requests
 * on every visit (docs/PERFORMANCE.md → Bundle budgets). Only the drawing files:
 * what they import stays where the entry already has it.
 */
const benchDraws = {
  name: 'bench-draws',
  test: /[\\/]src[\\/]devices[\\/](?:core|quanta)[\\/](?:[\w-]+-draw|e-scooter-mesh|e-scooter-paths)\.ts$/
}
const chunking = { output: { codeSplitting: { includeDependenciesRecursively: false, groups: [benchDraws] } } }

export default defineConfig({
  root: 'src',
  base,
  // precache: writes dist/sw.js for offline classroom boots (docs/CLASSROOM.md).
  // buildStamp: dist/version.json + <meta name="build-sha"> (#278); before precache, which skips version.json.
  plugins: [wgslInclude(), glslStrip(), buildStamp(), precache()],
  // Compared with sim_core_source_hash() in the loaded binary (src/wasm/index.ts):
  // a mismatch means the shipped sim_core.wasm predates these C++ sources.
  define: {
    __SIM_CORE_SOURCE_HASH__: JSON.stringify(simCoreSourceHash()),
  },
  build: {
    outDir: '../dist',
    emptyOutDir: true,
    // Every WebGPU-capable browser supports ES2022.
    target: 'es2022',
    // Maps are emitted but not referenced from the bundle. `npm run release:build`
    // moves them (and .vite/) out of the deployed artifact — CI keeps them as a
    // workflow artifact.
    sourcemap: 'hidden',
    // Emits dist/.vite/manifest.json (bundle-budget baseline).
    manifest: true,
    rolldownOptions: chunking,
  },
  worker: {
    format: 'es',
    rolldownOptions: chunking,
  },
  server: {
    https: false,
    host: 'localhost',
    port: 5173,
    // Pre-transform the entry graph at server start; cold transforms on
    // SwiftShader VMs can exceed 90 s (see playwright.config.js).
    warmup: { clientFiles: ['./main.ts'] },
  },
  preview: {
    https: false,
  },
  // .wasm / .glb are assets: `new URL('./sim-core/sim_core.wasm', import.meta.url)`
  // in src/wasm/index.ts emits a content-hashed sim_core.wasm.
  assetsInclude: ['**/*.wasm', '**/*.glb'],
})
