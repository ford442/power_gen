/**
 * e-scooter — the scooter's energy system balances, regenerates only what it
 * physically can, and every extra generator pays for itself honestly.
 *
 *   1. NMC OCV is monotone over 39 … 54.6 V for 13 cells.
 *   2. Hub as a motor: current capped by throttle, duty and back-EMF; no
 *      torque at the no-load speed.
 *   3. Hub as a generator: never more than k_e·ω / 2R, never more than the
 *      charge headroom, nothing at standstill.
 *   4. Gentle braking is mostly regen, hard braking mostly friction heat, and
 *      a full pack (BMS cutoff) sends all of it to the disc.
 *   5. The Auto ride holds the downhill on regen, charges back, and reports
 *      sane Wh/km and a regen share in (0, 1).
 *   6. Parked in the sun the deck charges the pack; in the dark it drains.
 *   7. Generators: the stem turbine's drag costs more than it returns, the
 *      regen wheel only works under braking, the range extender burns fuel
 *      at its stated efficiency.
 *   8. Bad inputs are contained; the mesh / particle uniforms stay in range;
 *      the WGSL packet points match SCOOTER_PIPES.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import { bundleTs } from '../test-harness.mjs';

const sc = await bundleTs('src/devices/quanta/e-scooter.ts');
const plant = await bundleTs('src/devices/quanta/e-scooter-plant.ts');
const gens = await bundleTs('src/devices/quanta/e-scooter-generators.ts');
const mesh = await bundleTs('src/devices/quanta/e-scooter-mesh.ts');
const paths = await bundleTs('src/devices/quanta/e-scooter-paths.ts');
const C = plant.SCOOTER;
const DT = 1 / 60;

function run(s, seconds, drive = 1) {
  for (let i = 0; i < Math.round(seconds / DT); i++) sc.stepScooterPhysics(s, DT, drive);
  return s;
}

/** A scooter cruising flat out on a pinned throttle. */
function atSpeed(throttle = 1, seconds = 12) {
  const s = sc.createScooterPhysicsState();
  s.scooterRiderSetpoint = throttle;
  return run(s, seconds);
}

describe('e-scooter battery', () => {
  it('has a monotone NMC OCV over 39 … 54.6 V', () => {
    let prev = -Infinity;
    for (let x = 0; x <= 1.0001; x += 0.01) {
      const v = plant.scooterOcvV(x);
      assert.ok(v >= prev, `OCV not monotone at ${x}`);
      prev = v;
    }
    assert.ok(Math.abs(plant.scooterOcvV(0) - 39) < 1e-9);
    assert.ok(Math.abs(plant.scooterOcvV(1) - 54.6) < 1e-9);
  });

  it('solves P = V·I with V = OCV + I·R both ways', () => {
    for (const p of [-900, -50, 0, 120, 500]) {
      const ocv = plant.scooterOcvV(0.6);
      const i = plant.scooterPackCurrentA(ocv, p);
      assert.ok(Math.abs((ocv + i * C.packResistanceOhm) * i - p) < 1e-6, `P ${p}`);
    }
  });
});

describe('e-scooter hub motor', () => {
  it('motors within throttle, duty and back-EMF', () => {
    const V = 48;
    const stall = plant.scooterHub(1, 0, 0, V, 0, 1e9);
    assert.ok(Math.abs(stall.currentA - C.maxMotorA) < 1e-9, 'full throttle at standstill = I_max');
    assert.ok(Math.abs(plant.scooterHub(0.5, 0, 0, V, 0, 1e9).currentA - C.maxMotorA / 2) < 1e-9);
    const vNoLoad = (C.maxDuty * V / C.keVsPerRad) * C.wheelRadiusM;
    assert.equal(plant.scooterHub(1, 0, vNoLoad + 0.01, V, 0, 1e9).currentA, 0, 'no current above the no-load speed');
    const capped = plant.scooterHub(1, 0, 3, V, 0, 200);
    assert.ok(Math.abs(capped.busW - 200) < 1e-6, `pack limit: ${capped.busW}`);
  });

  it('regenerates no more than k_e·ω/2R or the charge headroom allows', () => {
    const V = 48;
    assert.equal(plant.scooterHub(0, 400, 0, V, 1e9, 1e9).busW, 0, 'no regen at standstill');
    for (const v of [0.3, 1, 3, 7]) {
      const r = plant.scooterHub(0, 400, v, V, 1e9, 1e9);
      const omega = v / C.wheelRadiusM;
      assert.ok(-r.currentA <= Math.min(C.maxRegenA, (C.keVsPerRad * omega) / (2 * C.phaseResistanceOhm)) + 1e-9, `I at ${v} m/s`);
      assert.ok(r.busW <= 0, 'generating delivers power');
      // Energy: what reaches the bus never exceeds the mechanical power taken.
      assert.ok(-r.busW <= -r.forceN * v + 1e-9);
    }
    const limited = plant.scooterHub(0, 400, 7, V, 150, 1e9);
    assert.ok(Math.abs(limited.busW + 150) < 1e-6, `headroom: ${limited.busW}`);
  });
});

describe('e-scooter braking', () => {
  it('turns gentle braking into charge and hard braking into heat', () => {
    const cruise = atSpeed(0.6);
    const gentle = structuredClone(cruise);
    gentle.scooterRiderSetpoint = -0.12;
    sc.stepScooterPhysics(gentle, DT, 1);
    assert.ok(gentle.scooterRegenW > 2 * gentle.scooterBrakeHeatW, `gentle: regen ${gentle.scooterRegenW} vs heat ${gentle.scooterBrakeHeatW}`);
    assert.ok(gentle.scooterBatteryA > 0, 'regen charges the pack');
    const hard = structuredClone(cruise);
    hard.scooterRiderSetpoint = -1;
    sc.stepScooterPhysics(hard, DT, 1);
    assert.ok(hard.scooterBrakeHeatW > 2 * hard.scooterRegenW, `hard: regen ${hard.scooterRegenW} vs heat ${hard.scooterBrakeHeatW}`);
    assert.ok(hard.scooterBatteryA <= C.maxChargeA + 1e-6, 'charge current limit');
  });

  it('stops charging on a full pack (regen only feeds the accessories) and the disc warms', () => {
    const s = atSpeed(0.6);
    s.scooterSoc = 0.99;
    s.scooterSunSetpointWm2 = 0;
    s.scooterRiderSetpoint = -0.3;
    const t0 = s.scooterDiscTempC;
    run(s, 0.5);
    assert.ok(s.scooterRegenW <= C.accessoryW + 1e-9, `regen ${s.scooterRegenW} W on a full pack`);
    assert.ok(s.scooterBatteryA <= 1e-9, 'BMS: no charge above the regen cutoff');
    assert.ok(s.scooterBrakeHeatW > 10 * s.scooterRegenW);
    assert.ok(s.scooterDiscTempC > t0 + 1, `disc ${t0} → ${s.scooterDiscTempC}`);
  });

  it('stops and holds without rolling backwards', () => {
    const s = atSpeed(0.6);
    s.scooterRiderSetpoint = -1;
    run(s, 6);
    assert.equal(s.scooterSpeedMps, 0);
    run(s, 1);
    assert.equal(s.scooterSpeedMps, 0);
  });
});

describe('e-scooter Auto ride', () => {
  it('rides the loop: holds the downhill on regen, sane Wh/km and regen share', () => {
    const s = sc.createScooterPhysicsState();
    let downhillRegen = 0, downhillHeat = 0, vMax = 0;
    for (let i = 0; i < Math.round((2 * plant.SCOOTER_RIDE_PERIOD_S) / DT); i++) {
      sc.stepScooterPhysics(s, DT, 1);
      vMax = Math.max(vMax, s.scooterSpeedKmh);
      if (s.scooterCycleS > 18 && s.scooterCycleS < 25) {
        downhillRegen += s.scooterRegenW;
        downhillHeat += s.scooterBrakeHeatW;
        assert.ok(s.scooterGradePct < 0);
      }
      assert.ok(s.scooterSoc > 0 && s.scooterSoc <= 1);
    }
    assert.ok(vMax > 23 && vMax < 26, `top speed ${vMax} km/h at drive 1`);
    assert.ok(downhillRegen > 0 && downhillHeat === 0, `downhill: regen ${downhillRegen}, heat ${downhillHeat}`);
    assert.ok(s.scooterWhPerKm > 4 && s.scooterWhPerKm < 25, `Wh/km ${s.scooterWhPerKm}`);
    assert.ok(s.scooterRegenEff > 0.2 && s.scooterRegenEff < 1, `regen share ${s.scooterRegenEff}`);
    assert.ok(s.scooterRecoveredWh > 0);
  });

  it('parks at drive 0, charging from the sun and draining in the dark', () => {
    const sun = sc.createScooterPhysicsState();
    sun.scooterSunSetpointWm2 = 1000;
    const soc0 = sun.scooterSoc;
    run(sun, 10, 0);
    assert.equal(sun.scooterSpeedMps, 0);
    const expected = 1000 * C.deckAreaM2 * C.deckEfficiency * C.mpptEfficiency;
    assert.ok(Math.abs(sun.scooterSolarW - expected) < 1e-9);
    assert.ok(sun.scooterSoc > soc0, 'sun charges a parked scooter');
    const dark = sc.createScooterPhysicsState();
    dark.scooterSunSetpointWm2 = 0;
    run(dark, 10, 0);
    assert.ok(dark.scooterSoc < soc0, 'accessories drain it in the dark');
  });
});

describe('e-scooter generators', () => {
  it('lists every generator once, index = setpoint value', () => {
    const keys = gens.SCOOTER_GENERATORS.map((g) => g.key);
    assert.equal(new Set(keys).size, keys.length);
    const catalog = JSON.parse(readFileSync(new URL('../../physics/devices.json', import.meta.url), 'utf8'));
    const sp = catalog.devices.find((d) => d.id === 'e-scooter').setpoints.find((x) => x.id === 'scooterGenerator');
    assert.equal(sp.max, keys.length - 1, 'setpoint max = last generator index');
    keys.forEach((k, i) => assert.equal(gens.scooterGeneratorIndex(k), i));
    assert.equal(gens.scooterGeneratorAt(NaN).key, 'none');
    assert.equal(gens.scooterGeneratorAt(99).key, keys[keys.length - 1]);
  });

  it('a stem turbine costs more in drag than it returns', () => {
    const g = gens.scooterGeneratorAt(gens.scooterGeneratorIndex('wind'));
    for (const v of [2, 5, 8]) {
      const o = g.step({ vMps: v, irradianceWm2: 0, brakeDemandN: 0, chargeHeadroomW: 1e9, throttle: 0.5, soc: 0.5, dt: DT }, {});
      assert.ok(o.busW > 0 && o.dragN * v > o.busW, `v ${v}: ${o.busW} W back for ${o.dragN * v} W of drag`);
    }
  });

  it('the regen wheel works only under braking, within its force', () => {
    const g = gens.scooterGeneratorAt(gens.scooterGeneratorIndex('regen-wheel'));
    const base = { vMps: 6, irradianceWm2: 0, chargeHeadroomW: 1e9, throttle: 0, soc: 0.5, dt: DT };
    assert.equal(g.step({ ...base, brakeDemandN: 0 }, {}).busW, 0);
    const o = g.step({ ...base, brakeDemandN: 500 }, {});
    assert.equal(o.brakeN, gens.REGEN_WHEEL.maxForceN);
    assert.ok(Math.abs(o.busW - o.brakeN * 6 * gens.REGEN_WHEEL.efficiency) < 1e-9);
  });

  it('the range extender is charge-sustaining and burns fuel at its efficiency', () => {
    const g = gens.scooterGeneratorAt(gens.scooterGeneratorIndex('range-extender'));
    const RX = gens.RANGE_EXTENDER;
    const mem = {};
    const base = { vMps: 5, irradianceWm2: 0, brakeDemandN: 0, chargeHeadroomW: 1e9, throttle: 0.3, dt: 1 };
    assert.equal(g.step({ ...base, soc: 0.85 }, mem).busW, 0, 'off between thresholds when not started');
    const on = g.step({ ...base, soc: 0.5 }, mem);
    assert.equal(on.busW, RX.electricW);
    assert.ok(Math.abs(mem.scooterFuelG - RX.electricW / RX.efficiency / RX.lhvJPerG) < 1e-12);
    assert.equal(g.step({ ...base, soc: 0.85 }, mem).busW, RX.electricW, 'hysteresis: still on');
    assert.equal(g.step({ ...base, soc: 0.95 }, mem).busW, 0, 'off at socOff');
  });

  it('carries each generator through the plant without breaking the balance', () => {
    for (let gi = 0; gi < gens.SCOOTER_GENERATORS.length; gi++) {
      const s = sc.createScooterPhysicsState();
      s.scooterGeneratorSetpoint = gi;
      run(s, 2 * plant.SCOOTER_RIDE_PERIOD_S);
      for (const k of ['scooterSoc', 'scooterSpeedKmh', 'scooterBatteryV', 'scooterBatteryA', 'scooterAuxW', 'scooterWhPerKm', 'scooterRegenEff']) {
        assert.ok(Number.isFinite(s[k]), `gen ${gi}: ${k} = ${s[k]}`);
      }
      assert.equal(s.scooterGeneratorIndex, gi);
      assert.ok(s.scooterAuxW >= 0);
    }
  });
});

describe('e-scooter robustness and drawing', () => {
  it('contains NaN dt, drive and setpoints', () => {
    const s = sc.createScooterPhysicsState();
    s.scooterRiderSetpoint = NaN;
    s.scooterSunSetpointWm2 = NaN;
    s.scooterGeneratorSetpoint = NaN;
    sc.stepScooterPhysics(s, NaN, NaN);
    sc.stepScooterPhysics(s, 1e9, 1e9);
    for (const k of ['scooterSoc', 'scooterSpeedMps', 'scooterBatteryV', 'scooterBatteryA', 'scooterBatteryTempC', 'scooterDiscTempC']) {
      assert.ok(Number.isFinite(s[k]), `${k} = ${s[k]}`);
    }
  });

  it('the plugin draws nothing of its own until the drawing chunk lands, then the scooter', async () => {
    const lazy = await bundleTs({
      contents: `
        export { deviceDraw, loadDeviceDraw, PAD_LAYOUT } from './src/devices/device-draw.ts';
        export { scooterPlugin } from './src/devices/quanta/e-scooter.ts';
      `,
      sourcefile: 'scooter-draw-entry.ts'
    });
    assert.equal(lazy.scooterPlugin.meshLayout, undefined);
    assert.equal(lazy.PAD_LAYOUT.cylinders().length, 1, 'placeholder pad only');
    assert.equal(lazy.deviceDraw(lazy.scooterPlugin), null, 'the first call starts the fetch');
    const draw = await lazy.loadDeviceDraw(lazy.scooterPlugin);
    assert.equal(lazy.deviceDraw(lazy.scooterPlugin), draw);
    assert.ok(draw.mesh(null, { time: 0 }).cylinders().length > 60);
  });

  it('draws a mesh for every generator and keeps particle uniforms in range', () => {
    for (let gi = 0; gi < gens.SCOOTER_GENERATORS.length; gi++) {
      const s = sc.createScooterPhysicsState();
      s.scooterGeneratorSetpoint = gi;
      run(s, 5);
      assert.ok(mesh.scooterMeshFromState(s, 1.5).cylinders().length > 60);
    }
    const u = sc.scooterParticleUniforms({ scooterSolarW: 1e9, scooterAuxW: 1e9, scooterGeneratorIndex: 3, scooterBatteryW: -1e9, scooterMotorW: 1e9 });
    assert.deepEqual(u, [1, 3.99, -1, 1]);
    // Regen packets start on the rear tyre and end at the controller.
    const flows = [0, 0, 0.5, -0.8];
    let onRim = 0;
    for (let i = 3; i < 400; i += 4) {
      const p = paths.scooterPacketPosition(i, (i * 0.618) % 1, 2.3, flows);
      assert.ok(p && p.every(Number.isFinite));
      const d = Math.hypot(p[0] - paths.SCOOTER_PIPES.motor[0], p[1] - paths.SCOOTER_PIPES.motor[1]);
      if (d > 0.5) onRim++;
    }
    assert.ok(onRim > 0);
    assert.equal(paths.scooterPacketPosition(0, 0.2, 1, [0, 0, 0, 0]), null);
  });

  it('keeps the WGSL packet points in step with SCOOTER_PIPES', () => {
    const wgsl = readFileSync(new URL('../../src/shaders/passes/particle-compute.wgsl', import.meta.url), 'utf8');
    const body = wgsl.slice(wgsl.indexOf('fn posScooter'), wgsl.indexOf('@compute'));
    const P = paths.SCOOTER_PIPES;
    for (const name of ['solar', 'controller', 'battery', 'motor']) {
      const m = body.match(new RegExp(`let ${name} = vec3f\\(([^)]*)\\)`));
      assert.ok(m, `posScooter has no ${name}`);
      assert.deepEqual(m[1].split(',').map(Number), [...P[name]], name);
    }
    for (let gi = 1; gi < P.aux.length; gi++) {
      const m = body.match(new RegExp(`gi == ${gi}\\.0\\) \\{ a = vec3f\\(([^)]*)\\)`));
      assert.ok(m, `posScooter has no aux point ${gi}`);
      assert.deepEqual(m[1].split(',').map(Number), [...P.aux[gi]], `aux ${gi}`);
    }
    const r = body.match(/let r = ([0-9.]+) \* \(1\.0 - k\)/);
    assert.ok(r && Number(r[1]) === paths.SCOOTER_SCENE.wheelR, 'regen spiral radius = wheelR');
  });
});
