# Release smoke and the State of the App

The release smoke is one production-mode check that runs against **any deployed
URL** and goes red on a console error, a page error, a failed request, an HTTP
status ≥ 400, a request to another host, a GPU error, or a broken core flow.
It is the evidence behind a release (#279); the deployment itself is
[`.github/workflows/static.yml`](../.github/workflows/static.yml) and the
README's *Deployment* section.

```bash
npm run test:smoke -- --url https://ford442.github.io/power_gen/preview/ --sha <commit>
npm run release:report            # smoke-results/STATE_OF_THE_APP.md + screenshots
```

| Option | |
|---|---|
| `--url` | the deployed app (required); no local server is started |
| `--sha` | the commit that must be live, 7–40 hex digits (required). The first flow compares it with the live `version.json` and the page's own build stamp |
| `--project webgl2\|webgpu` | one project only (default both) |
| `--wait <s>` | poll `version.json` up to this long for the SHA to appear (a deploy still propagating). It never accepts a different SHA |
| `--real-gpu` | the `webgpu` project on the machine's GPU instead of SwiftShader; records the adapter |
| `--inject <fault>` | self-test: `exception`, `missing-asset` or `server-error` — the run must go red |
| `-- <args>` | passed to Playwright (`-g "share-link"`, `--headed`) |

Setup: `npx playwright install chromium`; the `webgpu` project is headed, so on
a machine with no display the wrapper uses `xvfb-run`. Where the pinned browser
is not installed, `SMOKE_CHROMIUM=/path/to/chrome` (and `SMOKE_NO_SANDBOX=1`
as root) are local escape hatches, not CI settings. Results land in
`smoke-results/` (emptied on each run, git-ignored). Retries are off:
a flaky smoke is a failing smoke.

## What it checks

Flow id = the test title up to the first `:`. Sources: `e2e/smoke/*.smoke.js`
(project `webgl2`, headless) and `*.gpu-smoke.js` (project `webgpu`).

| Flow | Project | Checks |
|---|---|---|
| `identity` | webgl2 | live `version.json` SHA = `--sha` and not dirty; the page's `<meta name="build-sha">` and `getRendererInfo().build` agree with it and `dev` is false; the WASM badge reads `WASM ✓`, is `loaded` and not `stale` |
| `boot-webgl2` | webgl2 | explicit `?renderer=webgl2` boots the overview, keeps drawing, no hard-fail card |
| `boot-webgpu` | webgpu | default boot: probe ok, WebGPU frames, no device-lost card, `__gpuErrors` zero; records the adapter |
| `no-webgpu-card` | webgl2 | with WebGPU absent: card shows, Esc dismisses, the badge reopens it, **Reload with WebGL2** lands on a running WebGL2 page |
| `operator` | webgl2 | Spin-up → RPM > 0 → E-stop → Reset back to STANDBY |
| `benches-webgl2` / `benches-webgpu` | both | the overview and all 16 benches focus and draw; one screenshot each; on WebGPU `__gpuErrors` stays zero |
| `lab-modes` | webgl2 | Showroom / Lab / Twin with `?mockHardware=1`; the link stays up; Twin opens the gauges |
| `share-link-v2` | webgl2 | `lab.loadConfig` → `#lab2=` link → boots the same bench, look, seed and coupling in a fresh browser profile |
| `share-link-v1` | webgl2 | an old `#lab=v1;…` link still applies |
| `lab-json-drop` | webgl2 | a dropped `.lab.json` loads; a junk `#lab2=` is ignored, not fatal |
| `tour` | webgl2 | the hall tour plays and focuses its bench |
| `analysis` | webgl2 | the lazy analysis panel loads uPlot, draws two runs and the linear fit; Esc closes |
| `circuit` | webgl2 | `?circuit=transformer-bridge-rc&mode=transformer` opens the wired bench, the solver stays attached |
| `telemetry-export` | webgl2 | record, then the CSV download arrives with a header and rows |
| `service-worker` | webgl2 | first visit installs and precaches; with the network off a reload still boots |

Every flow also runs the **collector** (`e2e/smoke/collector.js`) on every page
it opens, including the fresh profile of the share-link flow and the offline
reload:

| Event | Fatal unless allowlisted |
|---|---|
| `console.error` | yes (console *warnings* are listed in the report, not fatal) |
| uncaught exception / unhandled rejection | yes |
| `requestfailed` | yes |
| HTTP status ≥ 400 | yes |
| request to a host other than the app's own | yes — **no allowlist**: the app talks to its own origin only |
| `window.__gpuErrors` (uncaptured, scoped, lost) | yes (WebGPU) |
| a 5xx on a GET that answers < 400 when retried **once** | no — reported as *transient 5xx* with both statuses |

## The allowlist

`e2e/smoke/allowlist.json` is the only one. An entry is `kind` + a regex on the
message + optionally the flows it applies to + a **reason**; the smoke refuses
to start on an entry without a reason (`scripts/tests/smoke-collector.test.mjs`).
Allowlisted events are not hidden: the report lists each with its reason.

Today it holds two entries, both for the `no-webgpu-card` flow only: the
`console.error` lines `[webgpuProbe] FAIL` and `[boot] WebGPU hard-fail`, which
are the app's deliberate, logged answer to "no WebGPU adapter". The same lines
anywhere else fail the run.

## Proving it fails

A smoke that cannot go red proves nothing. Each of these must exit non-zero:

```bash
npm run test:smoke -- --url <url> --sha 0000000                    # wrong expected commit
npm run test:smoke -- --url <url> --sha <sha> --inject missing-asset   # a .glb answers 404
npm run test:smoke -- --url <url> --sha <sha> --inject exception       # an uncaught exception 4 s after load
npm run test:smoke -- --url <url> --sha <sha> --inject server-error    # a .glb answers 503, also on retry
npm run test:smoke -- --url <url> --sha <sha> --inject transient-5xx   # 503 once, then fine: stays GREEN, listed as transient
```

The two `.glb` injections need a flow that loads a bench (`benches-webgpu`, `benches-webgl2`); the overview alone does not.

Output of these runs is in the State of the App for #279.

## The report

`npm run release:report` reads `smoke-results/` and writes
`smoke-results/STATE_OF_THE_APP.md`: deployed URL and full commit SHA,
per-flow console / network / GPU table, every allowlisted and transient entry,
the warnings, test counts, browser and GPU (software or real, with the adapter
name), the screenshots of the live app with a checklist of the required ones
(overview on both renderers, every bench, the no-WebGPU card, the offline
reload), and open problems (`--known <file>`). It **never writes GO**: that
verdict, the owner's real-GPU pass and the five green `Validate` runs are a
person's judgement (`--verdict GO|NO-GO`). Extra Playwright JSON reports and CI
links can be added with `--suite name=file.json` and `--ci-run label=url`.

## CI

After every deploy, the `smoke` job of `static.yml` runs the smoke against
`<pages url>/preview/` expecting the preview SHA, uploads the `state-of-the-app`
artifact (report, flow records, screenshots; 90 days) and posts the commit
status `release-smoke/preview` on that SHA. **Promotion to production needs that
status green for the production SHA**: `release-resolve.mjs` asks
`scripts/lib/promotion-gate.mjs` before it builds anything. A commit that is
already live on production is not re-gated (every run rebuilds production), so
the gate only stops a *change*. There is no bypass switch on purpose.

## Performance and edge cases (#281)

`npm run test:perf -- --url <preview URL> --check` measures the same deployed build the smoke
just proved is the right commit: transfer and time to first frame (cold, warm, with the service
worker), per-view FPS, and five cycles of heap / GPU-object counts — the numbers go into the State
of the App next to the smoke result. Contract, gates and the edge-case table:
[`PERFORMANCE.md`](./PERFORMANCE.md).

## The owner's real-GPU pass

Software rendering says nothing about a real adapter. On a machine with Chrome
or Edge and a GPU:

```bash
npm run test:smoke -- --url https://ford442.github.io/power_gen/preview/ --sha <commit> --project webgpu --real-gpu
npm run release:report
```

The frame-rate half of #281 is the same machine, the same session
(`npm run test:perf -- --url <preview URL> --project webgpu --real-gpu --mode views`:
overview ≥ 45 FPS, plus the per-bench floors for the named adapter —
[`PERFORMANCE.md`](./PERFORMANCE.md#frame-rate-per-view)).

`--real-gpu` drops the SwiftShader flags. `boot-webgpu` records the adapter
(vendor, architecture, whether it is a fallback adapter), `__gpuErrors` is read
after every bench, and every bench has a screenshot. A run on a software
adapter shows `isFallbackAdapter: true`.
