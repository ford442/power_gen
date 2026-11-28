import { defineConfig, devices } from '@playwright/test';

/**
 * Release smoke (#279): production-mode, headless-friendly checks against ANY
 * deployed URL. No web server — the page under test is whatever
 * `SMOKE_URL` points at. Run it with
 *
 *   npm run test:smoke -- --url https://ford442.github.io/power_gen/preview/ --sha <commit>
 *
 * (scripts/smoke.mjs checks the arguments, wraps the headed project in
 * xvfb-run when there is no display, and exports SMOKE_URL / SMOKE_SHA).
 * Docs: docs/RELEASE.md.
 *
 * Two projects, one report:
 *   webgl2   headless Chromium. Everything that does not need a GPU: the
 *            no-WebGPU card, share links, tours, circuit, offline, …
 *   webgpu   headed Chromium on SwiftShader's Vulkan (see
 *            playwright.webgpu.config.js for why headed), or a real GPU
 *            when SMOKE_REAL_GPU=1 (no software flags; records the adapter).
 *
 * Retries are off on purpose: a flaky smoke is a failing smoke.
 *
 * Local escape hatch, not for CI: SMOKE_CHROMIUM=/path/to/chrome when the
 * Playwright-pinned browser is not installed; SMOKE_NO_SANDBOX=1 as root.
 */
const SOFTWARE_WEBGPU_ARGS = [
  '--enable-unsafe-webgpu',
  '--enable-features=Vulkan',
  '--use-vulkan=swiftshader',
  '--use-angle=swiftshader',
  '--ignore-gpu-blocklist'
];
const REAL_GPU_ARGS = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'];

const launchOptions = (args = []) => ({
  args: [...args, ...(process.env.SMOKE_NO_SANDBOX === '1' ? ['--no-sandbox'] : [])],
  ...(process.env.SMOKE_CHROMIUM ? { executablePath: process.env.SMOKE_CHROMIUM } : {})
});

const OUT = process.env.SMOKE_OUT ?? 'smoke-results';

export default defineConfig({
  testDir: 'e2e/smoke',
  fullyParallel: false,
  workers: 1,
  retries: 0,
  forbidOnly: true,
  reporter: [['list'], ['json', { outputFile: `${OUT}/playwright.json` }]],
  outputDir: `${OUT}/traces`,
  timeout: 420_000,
  globalSetup: './e2e/smoke/global-setup.js',
  use: {
    serviceWorkers: 'allow',
    trace: 'off',
    video: 'off',
    screenshot: 'off',
    actionTimeout: 60_000,
    navigationTimeout: 120_000
  },
  projects: [
    {
      name: 'webgl2',
      testMatch: /.*\.smoke\.js$/,
      use: { ...devices['Desktop Chrome'], viewport: { width: 800, height: 500 }, launchOptions: launchOptions() }
    },
    {
      name: 'webgpu',
      testMatch: /.*\.gpu-smoke\.js$/,
      use: {
        ...devices['Desktop Chrome'],
        headless: false,
        // Small on purpose: a software rasteriser's frame time scales with pixels.
        viewport: { width: 1024, height: 640 },
        launchOptions: launchOptions(process.env.SMOKE_REAL_GPU === '1' ? REAL_GPU_ARGS : SOFTWARE_WEBGPU_ARGS)
      }
    }
  ]
});
