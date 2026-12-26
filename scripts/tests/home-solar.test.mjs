/**
 * home-solar — the residential PV + battery bench balances its energy and
 * stays inside its own limits.
 *
 *   1. The sun: no irradiance at night, peak near noon, clarity scales it.
 *   2. Panels: hot cells lose power (γ < 0); 1000 W/m² at 25 °C would be STC.
 *   3. LFP OCV is monotone in SoC and spans 48 … 55.2 V for 16 cells.
 *   4. Every instant balances: PV + grid = load + battery.
 *   5. A clear day charges the pack and the evening drains it; SoC stays in
 *      [socMin, socMax], and today's yield tracks the day forecast.
 *   6. A pinned load is honoured; a NaN dt / drive is contained.
 *   7. The WGSL and TS particle paths agree on the scene points.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

const hs = await bundleTs('src/devices/quanta/home-solar.ts');
const draw = await bundleTs('src/devices/quanta/home-solar-draw.ts');
const C = hs.HOME_SOLAR;

describe('home-solar plant', () => {
  it('has no sun at night and a noon peak that clarity scales', () => {
    assert.equal(hs.planeOfArrayIrradiance(2, 1), 0);
    assert.equal(hs.planeOfArrayIrradiance(22, 1), 0);
    const noon = hs.planeOfArrayIrradiance(12, 1);
    assert.ok(noon > 700 && noon < 1100, `noon POA ${noon}`);
    assert.ok(hs.planeOfArrayIrradiance(9, 1) < noon);
    assert.ok(hs.planeOfArrayIrradiance(12, 0.3) < noon * 0.35);
  });

  it('loses panel power to cell temperature', () => {
    const p = hs.arrayDcPowerW(1000);
    assert.ok(p < C.arrayStcW && p > C.arrayStcW * 0.85, `P(1000) = ${p}`);
    assert.equal(hs.arrayDcPowerW(0), 0);
  });

  it('has a monotone LFP OCV over 48 … 55.2 V', () => {
    let prev = -Infinity;
    for (let s = 0; s <= 1.0001; s += 0.01) {
      const v = hs.batteryOcvV(s);
      assert.ok(v >= prev, `OCV not monotone at ${s}`);
      prev = v;
    }
    assert.ok(Math.abs(hs.batteryOcvV(0) - 48) < 1e-9);
    assert.ok(Math.abs(hs.batteryOcvV(1) - 55.2) < 1e-9);
  });

  it('balances every instant: PV + grid = load + battery', () => {
    for (const [h, clar, soc, load] of [[12, 1, 0.5, 500], [12, 1, 1, 500], [20, 1, 0.5, 2000], [20, 1, 0.1, 2000], [10, 0.4, 0.6, 9000]]) {
      const f = hs.balanceFlows(h, clar, soc, load);
      assert.ok(Math.abs(f.pvW + f.gridW - f.loadW - f.batteryW) < 1e-6, JSON.stringify(f));
      assert.ok(Math.abs(f.batteryW) <= C.batteryMaxW + 1e-9);
      if (soc >= C.socMax) assert.ok(f.batteryW <= 0, 'charged a full pack');
      if (soc <= C.socMin) assert.ok(f.batteryW >= 0, 'drained an empty pack');
    }
  });

  it('charges by day, drains by night, and yields what it forecast', () => {
    const s = hs.createHomeSolarPhysicsState();
    s.homeSolarHour = 0;
    s.homeSolarSoc = 0.5;
    s.homeSolarYieldKwh = 0;
    const dt = 1 / 60;
    const stepsPerHour = Math.round(C.daySeconds / 24 / dt);
    let socAt15 = 0, socAt5 = 0, yieldEnd = 0;
    for (let h = 0; h < 24; h++) {
      for (let i = 0; i < stepsPerHour; i++) {
        hs.stepHomeSolarPhysics(s, dt, 1);
        assert.ok(s.homeSolarSoc >= C.socMin - 1e-12 && s.homeSolarSoc <= C.socMax + 1e-12);
        if (s.homeSolarHour < 24 && s.homeSolarHour > 23.9) yieldEnd = s.homeSolarYieldKwh;
      }
      if (h === 4) socAt5 = s.homeSolarSoc;
      if (h === 14) socAt15 = s.homeSolarSoc;
    }
    assert.ok(socAt5 < 0.5, `night drained: ${socAt5}`);
    assert.ok(socAt15 > socAt5 + 0.2, `day charged: ${socAt5} → ${socAt15}`);
    const fc = s.homeSolarForecastKwh;
    assert.ok(fc > 20 && fc < 50, `forecast ${fc} kWh for 6 kW clear day`);
    assert.ok(Math.abs(yieldEnd - fc) / fc < 0.03, `yield ${yieldEnd} vs forecast ${fc}`);
  });

  it('honours a pinned load and contains bad inputs', () => {
    const s = hs.createHomeSolarPhysicsState();
    s.homeSolarLoadSetpointW = 4200;
    hs.stepHomeSolarPhysics(s, 1 / 60, 0.5);
    assert.equal(s.homeSolarLoadW, 4200);
    hs.stepHomeSolarPhysics(s, NaN, NaN);
    for (const k of ['homeSolarSoc', 'homeSolarPvW', 'homeSolarBatteryV', 'homeSolarBatteryA', 'homeSolarGridW']) {
      assert.ok(Number.isFinite(s[k]), `${k} = ${s[k]}`);
    }
  });

  it('draws a mesh and its particle uniforms stay in range', () => {
    const mesh = draw.homeSolarMeshFromState(hs.createHomeSolarPhysicsState()).cylinders();
    assert.ok(mesh.length > 40);
    const u = hs.homeSolarParticleUniforms({ homeSolarPvW: 1e9, homeSolarBatteryW: -1e9, homeSolarLoadW: 1e9, homeSolarGridW: -1e9 });
    assert.deepEqual(u, [1, -1, 1, -1]);
  });

  it('keeps the WGSL scene points in step with HOME_SOLAR_SCENE', () => {
    const wgsl = readFileSync(new URL('../../src/shaders/passes/particle-compute.wgsl', import.meta.url), 'utf8');
    const S = draw.HOME_SOLAR_SCENE;
    for (const name of ['panel', 'inverter', 'battery', 'house', 'grid']) {
      const m = wgsl.match(new RegExp(`let ${name} = vec3f\\(([^)]*)\\)`));
      assert.ok(m, `posHomeSolar has no ${name}`);
      assert.deepEqual(m[1].split(',').map(Number), [...S[name]], name);
    }
  });
});
