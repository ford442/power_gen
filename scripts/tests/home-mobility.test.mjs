/* global window -- installed on globalThis by bootLiveLab() */
/**
 * home-mobility — the home ↔ scooter link moves energy and loses none (ADR-0023).
 *
 *   1. The charger: 4 A constant current, a 54.6 V taper, never an overfull pack.
 *   2. A full day closes, from an empty, a middling and a full home battery and
 *      scooter, under a clear and an overcast sky and at three frame rates:
 *        house      every kWh in the ledger, to 1e-9 kWh
 *        charger    wall × efficiency = into the pack, to 1e-9 kWh
 *        scooter    within 0.2 % of what went through it (Euler steps)
 *      and the ledger agrees with the plants' own meters, integrated here.
 *   3. One clock: both plants advance by the same simulated time in the
 *      overview and in either bench's focus, and stand still together elsewhere.
 *   4. Off, or with a bench switched off, both benches are what they were.
 *   5. The state travels: rewind, snapshot, `#lab2=` link, telemetry CSV.
 *   6. The switch is its own: no other bus sets it, and it sets no other bus.
 *   7. The challenge: the plan as it stands loses, better plans win.
 *   8. The Sankey: boxes are as tall as what passes through them.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { before, beforeEach, describe, it } from 'node:test';
import { bootLiveLab } from '../lib/live-lab.mjs';
import { ROOT } from '../test-harness.mjs';

/** Scooter-side tolerance, as a share of the energy that went through it in a day. */
const SCOOTER_TOLERANCE = 0.002;
const EXACT_KWH = 1e-9;

let lab, X, session, net, home, scooter;

before(async () => {
  lab = await bootLiveLab({
    backend: 'js',
    exports: `
      export * as mobility from './src/mobility/network';
      export * as challenge from './src/mobility/challenge';
      export * as ledger from './src/mobility/ledger';
      export * as sankey from './src/mobility/sankey';
      export { HOUSE_CHART, SCOOTER_CHART } from './src/mobility/flow-chart';
      export * as route from './src/devices/quanta/commute-route';
      export { HOME_SOLAR, HOME_SOLAR_TIME_SCALE } from './src/devices/quanta/home-solar';
      export { SCOOTER, scooterOcvV, scooterPackWh, scooterStoredKwh } from './src/devices/quanta/e-scooter-plant';
      export { Timeline } from './src/timeline/timeline';
      export { packDeviceState, PLANT_STATE_LAYOUT_HASH, DEVICE_STATE_LAYOUT } from './src/session/plant-snapshot';
      export { captureShareConfig, applyLabConfig, encodeShareHash, decodeShareHash } from './src/seg-explainer/lab-url';
      export { TELEMETRY_CSV_COLUMNS } from './src/telemetry/telemetry-schema';
      export { wireHomeMobility } from './src/mobility/entry';
      export { snapshotStoredLabValues } from './src/config/lab-config';
      export { validateExperiment } from './src/experiments/validate';
      export { planLabMode } from './src/lab-mode';
    `
  });
  ({ X, session } = lab);
  X.wireHomeMobility();
});

/** Fresh benches, linked, nothing pinned. */
beforeEach(async () => {
  await window.setHomeMobility(false);
  for (const id of ['home-solar', 'e-scooter']) {
    const physicsState = X.createDevicePhysicsState(id);
    session.devices[id] = { id, physicsState, physics: physicsState };
  }
  session.devicesEnabled['home-solar'] = true;
  session.devicesEnabled['e-scooter'] = true;
  session.currentView = 'overview';
  await window.setHomeMobility(true);
  net = session.mobility;
  home = session.devices['home-solar'].physicsState;
  scooter = session.devices['e-scooter'].physicsState;
});

const simHours = () => home.homeSolarDay * 24 + home.homeSolarHour;
const TRIP = () => X.route.TRIP;

/** Step the pair alone (no other bench), `dt` lab seconds a frame, for `hours` simulated hours. */
function runHours(hours, { dt = 1 / 60, drive = 1, each } = {}) {
  const batch = { simSteps: [dt], drive, replayLocked: false, useWasm: false, held: false };
  const end = simHours() + hours;
  let frames = 0;
  while (simHours() < end - 1e-9) {
    net.step(batch);
    each?.(dt);
    assert.ok(++frames < 200_000, 'the simulated clock is stuck');
  }
  return frames;
}

const flows = (books) => new Map([...books.house, ...books.scooter].map((f) => [f.id, f.kwh]));

describe('charger', () => {
  it('is constant-current, then tapers at 54.6 V, then stops', () => {
    const { chargerPowerW, CHARGER } = X.mobility;
    let prev = Infinity;
    let sawConstant = false;
    let sawTaper = false;
    for (let soc = 0; soc <= 1.0001; soc += 0.005) {
      const ocv = X.scooterOcvV(Math.min(1, soc));
      const r = X.SCOOTER.packResistanceOhm;
      // P = I·(OCV + I·R), solved for the current that gives this power.
      const amps = (Math.sqrt(ocv * ocv + 4 * r * chargerPowerW(Math.min(1, soc))) - ocv) / (2 * r);
      assert.ok(amps <= CHARGER.currentA + 1e-9 && ocv + amps * r <= CHARGER.voltageV + 1e-9, `${amps} A at ${soc}`);
      assert.ok(amps <= prev + 1e-9, `the current rises again at ${soc}`);
      sawConstant ||= Math.abs(amps - CHARGER.currentA) < 1e-9;
      sawTaper ||= amps > 0 && amps < CHARGER.currentA - 1e-6;
      prev = amps;
    }
    assert.ok(sawConstant && sawTaper, `constant current ${sawConstant}, taper ${sawTaper}`);
    assert.equal(chargerPowerW(1), 0);
  });

  it('never puts more into a pack than it has room for, however long the step', () => {
    const { chargerPowerW } = X.mobility;
    for (const soc of [0, 0.5, 0.95, 0.99]) {
      const holdS = 6 * 3600;
      const wh = (chargerPowerW(soc, holdS) * holdS) / 3600;
      const roomWh = X.scooterPackWh(1) - X.scooterPackWh(soc);
      assert.ok(wh < roomWh * 1.15, `${wh.toFixed(1)} Wh into ${roomWh.toFixed(1)} Wh of room at ${soc}`);
    }
  });
});

describe('a full day conserves energy', () => {
  const { min, max } = { min: 0.1, max: 1 };
  const cases = [];
  for (const [homeName, homeSoc] of [['empty', min], ['half-full', 0.5], ['full', max]]) {
    for (const [packName, packSoc] of [['empty', 0], ['half-full', 0.5], ['full', 1]]) {
      for (const drive of [0, 1]) cases.push({ homeName, homeSoc, packName, packSoc, drive });
    }
  }

  function closes({ homeSoc, packSoc, drive, dt = 1 / 60, load = null, gen = null, what }) {
    home.homeSolarHour = 6; // both legs fall inside the day
    home.homeSolarSoc = homeSoc;
    scooter.scooterSoc = packSoc;
    home.homeSolarLoadSetpointW = load;
    scooter.scooterGeneratorSetpoint = gen;
    net.resetLedger();
    // The plants' own meters, integrated outside the ledger.
    const meter = { pv: 0, load: 0, gridIn: 0, gridOut: 0, charger: 0 };
    runHours(24, {
      dt, drive, each: (labS) => {
        const h = (labS * home.homeSolarClockScale) / 3600;
        meter.pv += (home.homeSolarPvW * h) / 1000;
        meter.load += (home.homeSolarLoadW * h) / 1000;
        meter.gridIn += (Math.max(0, home.homeSolarGridW) * h) / 1000;
        meter.gridOut += (Math.max(0, -home.homeSolarGridW) * h) / 1000;
        meter.charger += (home.homeSolarScooterW * h) / 1000;
        assert.ok(home.homeSolarSoc >= X.HOME_SOLAR.socMin - 1e-12 && home.homeSolarSoc <= X.HOME_SOLAR.socMax + 1e-12, what);
        assert.ok(scooter.scooterSoc >= 0 && scooter.scooterSoc <= 1, what);
      }
    });
    const books = X.ledger.mobilityLedger(net.pair());
    const f = flows(books);
    for (const flow of [...books.house, ...books.scooter]) {
      if (!flow.note) assert.ok(flow.kwh >= 0, `${what}: ${flow.id} = ${flow.kwh}`);
    }
    const near = (a, b, name) => assert.ok(Math.abs(a - b) <= EXACT_KWH, `${what}: ${name} ${a} vs ${b}`);
    near(f.get('homeResidual'), 0, 'house residual');
    near(f.get('pvHouse') + f.get('pvBattery') + f.get('pvScooter') + f.get('pvGrid'), meter.pv, 'PV');
    near(f.get('gridHouse') + f.get('gridScooter'), meter.gridIn, 'grid import');
    near(f.get('pvGrid'), meter.gridOut, 'grid export');
    const wall = f.get('pvScooter') + f.get('batteryScooter') + f.get('gridScooter');
    near(wall, meter.charger, 'charger draw');
    near(f.get('pvHouse') + f.get('batteryHouse') + f.get('gridHouse') + wall, meter.load, 'home load includes the charger');
    near(wall * X.mobility.CHARGER.efficiency, scooter.scooterLedgerChargerKwh, 'charger output');

    const through = f.get('viaPv') + f.get('viaBattery') + f.get('viaGrid') + f.get('deck') + f.get('generator') + f.get('packOut');
    const off = Math.abs(f.get('scooterResidual'));
    assert.ok(off <= SCOOTER_TOLERANCE * through, `${what}: scooter residual ${(off * 1000).toFixed(3)} Wh of ${(through * 1000).toFixed(1)} Wh`);
    return f;
  }

  for (const c of cases) {
    const what = `home ${c.homeName}, scooter ${c.packName}, ${c.drive ? 'clear' : 'overcast'}`;
    it(what, () => {
      const f = closes({ ...c, what });
      if (c.homeSoc === min && !c.drive) assert.ok(f.get('gridHouse') > 0, 'an empty battery on a grey day imports');
      if (c.homeSoc === max && c.drive) assert.ok(f.get('pvGrid') > 0, 'a full battery on a clear day exports');
      // An empty pack can take the rider only as far as its charge (the rest is pushed, and not counted).
      assert.ok(scooter.scooterLedgerKm > (c.packSoc ? 19.9 : 1), `${scooter.scooterLedgerKm} km`);
    });
  }

  it('at 10, 30 and 144 frames a second', () => {
    for (const fps of [10, 30, 144]) closes({ homeSoc: 0.1, packSoc: 0.4, drive: 0.5, dt: 1 / fps, what: `${fps} fps` });
  });

  it('with a heavy house and each extra generator fitted', () => {
    closes({ homeSoc: 0.3, packSoc: 0.6, drive: 0.6, load: 3000, what: '3 kW house' });
    for (const gen of [1, 2, 3, 4, 5]) closes({ homeSoc: 0.3, packSoc: 0.6, drive: 0.6, gen, what: `generator ${gen}` });
  });

  it('covers the charger from the grid only when the roof and the battery cannot', () => {
    home.homeSolarSoc = 0.1;
    home.homeSolarHour = 0;
    scooter.scooterSoc = 0.3;
    net.resetLedger();
    runHours(2, { drive: 1 });
    assert.ok(home.homeLedgerGridScooterKwh > 0.1, 'an empty battery at midnight');
    assert.equal(home.homeLedgerPvScooterKwh + home.homeLedgerBatteryScooterKwh, 0);

    home.homeSolarSoc = 0.9;
    scooter.scooterSoc = 0.3;
    net.resetLedger();
    runHours(2, { drive: 1 });
    assert.equal(home.homeLedgerGridScooterKwh, 0);
    assert.ok(home.homeLedgerBatteryScooterKwh > 0.1, 'a charged battery at night');
  });
});

describe('one clock, one stepper', () => {
  it('is a two-minute day parked and slower while riding, the same for both plants', () => {
    const { parked, riding } = X.mobility.MOBILITY_CLOCK;
    assert.equal(parked, X.HOME_SOLAR_TIME_SCALE);
    home.homeSolarHour = 6;
    net.resetLedger();
    let t = simHours();
    let rode = 0;
    runHours(24, {
      each: (dt) => {
        assert.equal(home.homeSolarClockScale, scooter.scooterClockScale);
        const scale = X.route.isRiding(scooter.scooterTripMode) || home.homeSolarClockScale === riding ? riding : parked;
        assert.ok(Math.abs((simHours() - t) * 3600 - dt * scale) < 1e-6);
        t = simHours();
        if (scale === riding) rode += dt * scale;
      }
    });
    const legMin = rode / 60 / 2;
    assert.ok(legMin > 24 && legMin < 35, `${legMin.toFixed(1)} simulated minutes for 10 km at 25 km/h with stops`);
    assert.ok(Math.abs(scooter.scooterLedgerKm - 20) < 0.05, `${scooter.scooterLedgerKm} km`);
  });

  it('runs the pair alike in the overview and in either focus, and pauses it elsewhere', () => {
    const dt = 1 / 60;
    const advance = (view) => {
      session.currentView = view;
      const before = simHours();
      const heat = scooter.scooterLedgerHeatKwh + scooter.scooterLedgerChargerKwh;
      for (let i = 0; i < 30; i++) lab.frame(dt);
      return { hours: simHours() - before, scooter: scooter.scooterLedgerHeatKwh + scooter.scooterLedgerChargerKwh - heat };
    };
    const expected = (0.5 * X.mobility.MOBILITY_CLOCK.parked) / 3600;
    for (const view of ['overview', 'home-solar', 'e-scooter']) {
      const a = advance(view);
      assert.ok(Math.abs(a.hours - expected) < expected * 0.1, `${view}: ${a.hours} h for ${expected} h`);
      assert.ok(a.scooter > 0, `${view}: the scooter did not charge`);
    }
    assert.deepEqual(advance('kelvin'), { hours: 0, scooter: 0 });
  });

  it('keeps the day when a bench is focused', () => {
    lab.frame(1 / 60);
    home.homeSolarSoc = 0.77;
    session.setMode('home-solar');
    session.setMode('e-scooter');
    session.setMode('overview');
    assert.equal(home.homeSolarSoc, 0.77);
    assert.notEqual(home.homeSolarClockScale, null);
  });

  it('parks, charges, unplugs and rides on request', () => {
    net.setSchedule(false);
    scooter.scooterSoc = 0.5;
    net.ride();
    runHours(0.1);
    assert.equal(scooter.scooterTripMode, TRIP().OUT);
    assert.equal(home.homeSolarScooterW, 0, 'a riding scooter cannot draw from the house');
    net.parkAndCharge();
    runHours(1.5);
    assert.equal(scooter.scooterTripMode, TRIP().HOME);
    assert.ok(home.homeSolarScooterW > 100 && scooter.scooterChargerW > 100);
    assert.ok(Math.abs(home.homeSolarScooterW * X.mobility.CHARGER.efficiency - scooter.scooterChargerW) < 1e-9);
    net.unplug();
    runHours(0.1);
    assert.equal(home.homeSolarScooterW, 0);
    assert.equal(scooter.scooterChargerW, 0);
  });

  it('waits for "Charge from"', () => {
    home.homeSolarHour = 18;
    scooter.scooterSoc = 0.5;
    scooter.scooterChargeFromHour = 23;
    net.resetLedger();
    runHours(4.8);
    assert.equal(scooter.scooterLedgerChargerKwh, 0);
    runHours(1);
    assert.ok(scooter.scooterLedgerChargerKwh > 0.05);
  });
});

describe('off is off', () => {
  /** Two seconds of both benches on their own, as numbers. */
  function isolated() {
    for (const id of ['home-solar', 'e-scooter']) {
      const physicsState = X.createDevicePhysicsState(id);
      session.devices[id] = { id, physicsState, physics: physicsState };
    }
    X.segOperator.driveLevel = 0.6;
    for (let i = 0; i < 120; i++) lab.frame(1 / 60);
    return ['home-solar', 'e-scooter'].map((id) => Array.from(X.packDeviceState(id, session.devices[id].physicsState)));
  }

  it('leaves both benches bit-identical to a lab that never loaded the bus', async () => {
    await window.setHomeMobility(false);
    const installed = isolated();
    session.mobility = null;
    const never = isolated();
    session.mobility = net;
    assert.deepStrictEqual(installed, never);
  });

  it('hands both benches back when it is switched off or one of them is', async () => {
    runHours(0.5);
    const handedBack = () => {
      assert.equal(home.homeSolarClockScale, null);
      assert.equal(scooter.scooterClockScale, null);
      assert.equal(home.homeSolarScooterW, 0);
      assert.equal(scooter.scooterChargerW, 0);
      const before = home.homeSolarHour;
      const cycle = scooter.scooterCycleS;
      for (let i = 0; i < 30; i++) lab.frame(1 / 60);
      assert.ok(home.homeSolarHour !== before, 'home runs its own day again');
      assert.ok(scooter.scooterCycleS !== cycle, 'the scooter runs its own ride again');
    };
    await window.setHomeMobility(false);
    handedBack();
    await window.setHomeMobility(true);
    runHours(0.5);
    session.devicesEnabled['e-scooter'] = false;
    lab.frame(1 / 60);
    assert.equal(net.owns('home-solar'), false);
    assert.equal(home.homeSolarClockScale, null);
  });

  it('keeps the C++ plant-state layout: the link has no C++ fields', () => {
    assert.equal(X.PLANT_STATE_LAYOUT_HASH, 0xa745ec40);
    for (const id of ['home-solar', 'e-scooter']) assert.equal(X.DEVICE_STATE_LAYOUT[id].wasmMode ?? null, null);
  });
});

describe('the state travels', () => {
  const packed = () => ['home-solar', 'e-scooter'].map((id) => Array.from(X.packDeviceState(id, session.devices[id].physicsState)));

  it('rewinds bit-identically, through a ride and a charge', () => {
    const timeline = new X.Timeline(session);
    timeline.attach();
    try {
      X.segOperator.driveLevel = 0.5;
      home.homeSolarHour = 7.7;
      scooter.scooterSoc = 0.7;
      const marks = [];
      for (let i = 0; i < 900; i++) {
        lab.frame(session.clock.frame([1 / 60, 1 / 75, 1 / 50][i % 3]));
        if (i === 400) scooter.scooterCommuteKmh = 15;
        if ([60, 380, 640, 850].includes(i)) marks.push({ t: timeline.now ?? timeline.status?.().now, state: packed(), mode: scooter.scooterTripMode });
      }
      assert.ok(marks.some((m) => m.mode === TRIP().OUT), 'the run should include the ride');
      for (const m of marks.reverse()) {
        timeline.seek(m.t);
        assert.deepStrictEqual(packed(), m.state, `t = ${m.t}`);
      }
    } finally {
      timeline.detach();
      session.clock.setPaused(false);
    }
  });

  it('snapshots carry the link, and switch the bus with them', async () => {
    runHours(3);
    const linked = await X.captureLabSnapshot();
    const state = packed();
    const roundTrip = JSON.parse(JSON.stringify(linked));

    await window.setHomeMobility(false);
    const apart = JSON.parse(JSON.stringify(await X.captureLabSnapshot()));
    lab.frame(1 / 60);

    assert.equal(await X.restoreLabSnapshot(roundTrip), true);
    assert.equal(net.couplingEnabled, true);
    assert.deepStrictEqual(packed(), state);
    runHours(1);

    assert.equal(await X.restoreLabSnapshot(apart), true);
    assert.equal(net.couplingEnabled, false);
    assert.equal(home.homeSolarClockScale, null);
  });

  it('a #lab2= link reopens on the same hour, charge, leg and ledger', async () => {
    home.homeSolarHour = 7.9;
    scooter.scooterCommuteKmh = 18;
    scooter.scooterReturnHour = 15;
    runHours(0.4);
    assert.equal(scooter.scooterTripMode, TRIP().OUT);
    const hash = await X.encodeShareHash(X.captureShareConfig());
    const then = X.ledger.mobilityLedger(net.pair());
    const was = { soc: scooter.scooterSoc, home: home.homeSolarSoc, m: scooter.scooterRouteM };

    // Another visitor: isolated benches, then the link.
    await window.setHomeMobility(false);
    Object.assign(scooter, X.createDevicePhysicsState('e-scooter'));
    Object.assign(home, X.createDevicePhysicsState('home-solar'));
    const fields = await X.decodeShareHash(hash);
    assert.equal(fields.homeMobility, true);
    await X.applyLabConfig(fields);

    assert.equal(scooter.scooterTripMode, TRIP().OUT);
    assert.equal(scooter.scooterCommuteKmh, 18);
    assert.equal(scooter.scooterReturnHour, 15);
    assert.ok(Math.abs(scooter.scooterSoc - was.soc) < 1e-6);
    assert.ok(Math.abs(home.homeSolarSoc - was.home) < 1e-6);
    assert.ok(Math.abs(scooter.scooterRouteM - was.m) < 0.01);
    const now = flows(X.ledger.mobilityLedger(net.pair()));
    for (const [id, kwh] of flows(then)) assert.ok(Math.abs(now.get(id) - kwh) < 5e-6, `${id}: ${now.get(id)} vs ${kwh}`);
  });

  it('refuses a mangled day and clamps a hand-edited one', () => {
    const good = net.share();
    for (const bad of ['', 'hm1;1,2;3', 'hm2;' + good.slice(4), good + ';x', good.replace(/^hm1;[^,]*/, 'hm1;abc')]) {
      assert.equal(net.applyShare(bad), false, bad.slice(0, 30));
    }
    const [v, h, s] = good.split(';');
    const hs = h.split(',');
    const ss = s.split(',');
    hs[2] = '7';
    ss[0] = '-3';
    ss[2] = '99';
    assert.equal(net.applyShare([v, hs.join(','), ss.join(',')].join(';')), true);
    assert.equal(home.homeSolarSoc, X.HOME_SOLAR.socMax);
    assert.equal(scooter.scooterSoc, 0);
    assert.equal(scooter.scooterTripMode, TRIP().BACK);
  });

  it('telemetry CSV has a column for every flow', () => {
    for (const column of ['home_solar_scooter_w', 'home_solar_day', 'home_solar_hour', 'scooter_charger_w', 'scooter_trip_mode', 'scooter_route_m',
      'scooter_ledger_km', 'scooter_challenge',
      ...['pv_house', 'pv_battery', 'pv_grid', 'pv_scooter', 'battery_house', 'battery_scooter', 'grid_house', 'grid_scooter'].map((f) => `home_ledger_${f}_kwh`),
      ...['charger', 'deck', 'generator', 'regen', 'road', 'heat'].map((f) => `scooter_ledger_${f}_kwh`)]) {
      assert.ok(X.TELEMETRY_CSV_COLUMNS.includes(column), `no CSV column ${column}`);
    }
    runHours(2);
    lab.frame(1 / 60);
    const snap = X.telemetryHub.getSnapshot();
    assert.equal(snap.devices['home-solar'].homeSolarScooterW, home.homeSolarScooterW);
    assert.equal(snap.devices['e-scooter'].scooterLedgerChargerKwh, scooter.scooterLedgerChargerKwh);
  });
});

describe('the switch', () => {
  it('is its own: no other bus sets it, and it sets no other bus', async () => {
    await window.setHomeMobility(false);
    session.fieldNetwork.setCouplingEnabled(true);
    session.chargeNetwork.setCouplingEnabled(true);
    session.energyNetwork.setCouplingEnabled(true);
    assert.equal(net.couplingEnabled, false);
    for (const bus of [session.fieldNetwork, session.chargeNetwork, session.energyNetwork]) bus.setCouplingEnabled(false);
    await window.setHomeMobility(true);
    for (const bus of [session.fieldNetwork, session.chargeNetwork, session.energyNetwork]) assert.equal(bus.couplingEnabled, false);
  });

  it('remembers the choice before it loads anything, and the last call wins', async () => {
    await window.setHomeMobility(false);
    const on = window.setHomeMobility(true);
    assert.equal(X.snapshotStoredLabValues(['homeMobility']).values().next().value, 'true');
    const off = window.setHomeMobility(false);
    await Promise.all([on, off]);
    assert.equal(net.couplingEnabled, false);
  });

  it('is off in a showroom and refused by an experiment', () => {
    assert.equal(X.planLabMode('showroom').forceOff.homeMobility, true);
    assert.equal(X.planLabMode('showroom', { homeMobility: true }).forceOff.homeMobility, false);
    assert.throws(() => X.validateExperiment({
      id: 'linked', title: 'Linked', config: { mode: 'home-solar', homeMobility: true }, steps: [{ at: 0, set: {} }], record: []
    }), /homeMobility/);
  });

  it('reads none of the illustrative benches', () => {
    for (const file of ['network', 'energy-bus', 'home-hub', 'scooter-member']) {
      const src = readFileSync(join(ROOT, `src/mobility/${file}.ts`), 'utf8');
      assert.doesNotMatch(src, /from '.*(energy-network|coupling)/, file);
    }
  });
});

describe('challenge: 20 km with no grid energy', () => {
  function play(plan = {}, load = null) {
    for (const key of ['scooterChargeFromHour', 'scooterCommuteKmh', 'scooterReturnHour', 'scooterDepartHour', 'scooterGeneratorSetpoint']) {
      scooter[key] = plan[key] ?? null;
    }
    home.homeSolarLoadSetpointW = load;
    net.startChallenge();
    const batch = { simSteps: [1 / 60], drive: 1, replayLocked: false, useWasm: false, held: false };
    for (let i = 0; i < 20_000 && scooter.scooterChallenge === X.challenge.CHALLENGE_STATE.RUNNING; i++) net.step(batch);
    return scooter.scooterChallenge;
  }

  it('is lost by the plan as it stands, and by burning petrol', () => {
    const { LOST } = X.challenge.CHALLENGE_STATE;
    assert.equal(play(), LOST);
    assert.ok(home.homeLedgerGridScooterKwh > 0, 'lost to the grid');
    assert.equal(play({ scooterGeneratorSetpoint: 5 }), LOST);
  });

  it('is won by coming home while the sun is up, by using less at home, or by riding slowly under a solar canopy', () => {
    const { WON } = X.challenge.CHALLENGE_STATE;
    for (const [name, plan, load] of [
      ['home by 15:00', { scooterReturnHour: 15 }],
      ['350 W house', {}, 350],
      ['canopy at 15 km/h', { scooterGeneratorSetpoint: 1, scooterCommuteKmh: 15 }]
    ]) {
      assert.equal(play(plan, load), WON, name);
      assert.ok(scooter.scooterLedgerKm > 19.9 && scooter.scooterSoc >= X.challenge.CHALLENGE.scooterSoc);
      assert.ok(home.homeLedgerGridScooterKwh <= X.challenge.CHALLENGE.gridKwh);
    }
  });

  it('gives the sky back when it ends', () => {
    net.startChallenge();
    assert.notEqual(home.homeSolarSkySetpoint, null);
    net.stopChallenge();
    assert.equal(home.homeSolarSkySetpoint, null);
    assert.equal(scooter.scooterChallenge, 0);
  });
});

describe('ledger and Sankey', () => {
  it('reads power between two moments of one run, and nothing across a rewind or a reset', () => {
    home.homeSolarHour = 12;
    scooter.scooterSoc = 0.5;
    net.resetLedger();
    runHours(0.2);
    const a = X.ledger.mobilityLedger(net.pair());
    runHours(0.2);
    const b = X.ledger.mobilityLedger(net.pair());
    const power = X.ledger.ledgerPower(a, b);
    const wall = power.get('pvScooter') + power.get('batteryScooter') + power.get('gridScooter');
    assert.ok(Math.abs(wall - home.homeSolarScooterW) < 5, `${wall} W vs ${home.homeSolarScooterW} W`);
    assert.equal(X.ledger.ledgerPower(b, a), null, 'rewound');
    assert.equal(X.ledger.ledgerPower(a, a), null, 'paused');
    assert.equal(X.ledger.ledgerPower(null, b), null);
    net.resetLedger();
    assert.equal(X.ledger.ledgerPower(b, X.ledger.mobilityLedger(net.pair())), null, 'reset');
  });

  it('has two charts that place every box and draw every flow of the ledger', () => {
    runHours(24);
    const books = X.ledger.mobilityLedger(net.pair());
    for (const [chart, list] of [[X.HOUSE_CHART, books.house], [X.SCOOTER_CHART, books.scooter]]) {
      const drawn = Object.keys(chart.ends);
      assert.deepEqual(drawn.toSorted(), list.filter((f) => !f.note).map((f) => f.id).toSorted());
      const boxes = Object.keys(chart.nodes);
      assert.deepEqual(boxes.filter((id) => drawn.includes(id)), [], 'a box named like a flow');
      assert.deepEqual(chart.columns.flat().filter((id) => !drawn.includes(id)).toSorted(), boxes.toSorted());
      const spec = { columns: chart.columns, flows: drawn.map((id) => ({ id, from: chart.ends[id][0], to: chart.ends[id][1], value: 1 })) };
      const { nodes, ribbons } = X.sankey.layoutSankey(spec, { width: 600, height: 230, marginX: 118, gap: 26, laneGap: 6, nodeWidth: 10, full: 10 });
      assert.equal(nodes.length, boxes.length);
      assert.equal(ribbons.size, drawn.length);
      for (const [id, d] of ribbons) assert.doesNotMatch(d, /NaN|undefined/, id);
    }
  });

  it('draws boxes as tall as what passes through them, inside the frame', () => {
    const { layoutSankey, niceCeil } = X.sankey;
    const spec = {
      columns: [['a', 'b'], ['ad', 'm'], ['d', 'e']],
      flows: [
        { id: 'ad', from: 'a', to: 'd', value: 3 }, { id: 'am', from: 'a', to: 'm', value: 2 },
        { id: 'bm', from: 'b', to: 'm', value: 1 }, { id: 'me', from: 'm', to: 'e', value: 3 },
        { id: 'zero', from: 'b', to: 'm', value: 0 }, { id: 'loop', from: 'm', to: 'm', value: 0.5 }
      ]
    };
    const box = { width: 600, height: 200, marginX: 100, gap: 20, laneGap: 6, nodeWidth: 10, full: 10 };
    const { nodes, ribbons } = layoutSankey(spec, box);
    const px = (200 - 20) / 10;
    const at = Object.fromEntries(nodes.map((n) => [n.id, n]));
    assert.ok(Math.abs(at.a.height - 5 * px) < 1e-9);
    assert.ok(Math.abs(at.m.height - 3.5 * px) < 1e-9, 'in and out both count the loop');
    for (const n of nodes) assert.ok(n.y >= 0 && n.y + n.height <= 200 + 1e-9, n.id);
    assert.ok(!ribbons.has('zero'));
    for (const d of ribbons.values()) assert.doesNotMatch(d, /NaN|Infinity/);
    assert.deepEqual([0, 0.3, 1, 1.2, 4.9, 5.1, 730].map(niceCeil), [1, 0.5, 1, 2, 5, 10, 1000]);
  });
});
