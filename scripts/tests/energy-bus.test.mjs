/**
 * energy-bus — the home AC bus takes any number of members (ADR-0023, amendment).
 *
 * test:home-mobility holds the real pair to its numbers. This one adds two
 * made-up benches no source file knows, a source (a flywheel) and a load (a hot
 * water tank), each a catalog row, a plant and a BusMember:
 *
 *   1. A full day of all four closes: the house to 1e-9 kWh, and what each port's
 *      ledger rows say is what its own plant gave or took.
 *   2. One clock: everyone advances alike, at the slowest scale any member asks for.
 *   3. Joining and leaving moves one member and nobody else's day.
 *   4. The ledger and the Sankey show each source and each load by itself.
 *   5. The catalog's `acPort` blocks: validation, and a member for every row.
 */
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { beforeEach, describe, it } from 'node:test';
import { emitAcPortsMatrix, validateAcPorts } from '../lib/catalog-ac-ports.mjs';
import { ROOT, bundleTs } from '../test-harness.mjs';

const X = await bundleTs({
  contents: `
    import './src/devices/register-plugins';
    export { registerDevice } from './src/devices/device-registry';
    export { createDevicePhysicsState } from './src/renderers/shared/device-physics';
    export * as ports from './src/devices/ac-ports';
    export { MEMBERS, MOBILITY_CLOCK, CHARGER, MobilityNetwork } from './src/mobility/network';
    export * as ledger from './src/mobility/ledger';
    export { houseChart, scooterChart } from './src/mobility/flow-chart';
    export { layoutSankey } from './src/mobility/sankey';
  `,
  sourcefile: 'energy-bus-entry.ts'
});

const catalog = JSON.parse(readFileSync(join(ROOT, 'physics/devices.json'), 'utf8'));
const EXACT_KWH = 1e-9;
/** The app's own rows, before the made-up ones are added below. */
const REAL_PORTS = X.ports.AC_MEMBERS.map((p) => p.device);

describe('the catalog', () => {
  it('has a member for every port and a port for every member', () => {
    assert.deepEqual(X.MEMBERS.map((m) => m.id).toSorted(), REAL_PORTS.toSorted());
  });

  it('is valid, and its table is in MODE_MATRIX.md', () => {
    assert.deepEqual(validateAcPorts(catalog.devices), []);
    assert.ok(readFileSync(join(ROOT, 'docs/MODE_MATRIX.md'), 'utf8').includes(emitAcPortsMatrix(catalog.devices)));
  });

  it('refuses a port the ledger could not keep', () => {
    const broken = (change) => {
      const devices = structuredClone(catalog.devices);
      change(Object.fromEntries(devices.map((d) => [d.id, d])));
      return validateAcPorts(devices).join('\n');
    };
    assert.match(broken((d) => { d.maglev.acPort = { role: 'hub', clockKey: 'x', ledger: 'M', label: 'M' }; }), /exactly one device is the hub/);
    assert.match(broken((d) => { delete d['home-solar'].acPort; }), /exactly one device is the hub/);
    assert.match(broken((d) => { d['e-scooter'].acPort.role = 'both'; }), /role: one of/);
    assert.match(broken((d) => { d['e-scooter'].acPort.clockKey = 'scooterTripMode'; }), /not a nullable field/);
    assert.match(broken((d) => { d['e-scooter'].acPort.hubKey = 'scooterChargerW'; }), /not in home-solar state.linkFields/);
    assert.match(broken((d) => { d['e-scooter'].acPort.ledger = 'Grid'; }), /hub's own/);
    assert.match(broken((d) => { d['e-scooter'].acPort.sign = -1; }), /unknown property/);
    // A new source needs its four totals on the hub before it may join.
    const missing = broken((d) => {
      d['home-solar'].state.linkFields.push({ key: 'homeSolarWindW' });
      d.maglev.state.linkFields = [{ key: 'windClockScale', type: 'nullable' }];
      d.maglev.acPort = { role: 'source', clockKey: 'windClockScale', hubKey: 'homeSolarWindW', ledger: 'Wind', label: 'Wind' };
    });
    for (const sink of ['House', 'Battery', 'Grid', 'Scooter']) assert.match(missing, new RegExp(`homeLedgerWind${sink}Kwh`));
  });

  it('is all the bus knows: no bench by name', () => {
    const src = readFileSync(join(ROOT, 'src/mobility/energy-bus.ts'), 'utf8');
    assert.doesNotMatch(src, /'(e-scooter|home-solar)'|scooter[A-Z]/);
  });
});

// ── two made-up benches ──────────────────────────────────────────────────────

const WHEEL = 'bus-test-wheel';
const TANK = 'bus-test-tank';
const plant = (id, start) => X.registerDevice({
  id,
  modeIndex: id === WHEEL ? 97 : 98,
  needsPhysicsState: true,
  defaults: { position: [0, 0, 0], particleCount: 8 },
  createPhysicsState: () => ({ kwh: start, w: 0, clock: null, simS: 0 }),
  stepPhysics: (s, dt) => {
    const simS = dt * (s.clock ?? 1);
    s.kwh += (s.w * simS) / 3.6e6;
    s.simS += simS;
  }
});
plant(WHEEL, 60);
plant(TANK, 0);
X.ports.AC_MEMBERS.push(
  { device: WHEEL, role: 'source', clockKey: 'clock', hubKey: 'testWheelW', ledger: 'Wheel', label: 'Flywheel', box: 'Flywheel' },
  { device: TANK, role: 'load', clockKey: 'clock', hubKey: 'testTankW', ledger: 'Tank', label: 'Water', box: 'Hot water' }
);

/** Its plant changes by exactly the port's power: `w` is + into the plant. */
const member = (id, powerW, scale = X.MOBILITY_CLOCK.parked) => ({
  id,
  joined: 0,
  left: 0,
  join(s) { this.joined++; s.startKwh = s.kwh; },
  leave(s) { this.left++; s.w = 0; },
  clearLedger(s) { s.startKwh = s.kwh; },
  clockScale: () => scale,
  powerW(s, frame) {
    const w = powerW(frame);
    s.w = -w;
    return w;
  }
});

let host, net, wheel, tank, home, scooter;

function boot(members) {
  const devices = {};
  for (const id of ['home-solar', 'e-scooter', WHEEL, TANK, 'kelvin']) {
    const physicsState = X.createDevicePhysicsState(id);
    devices[id] = { id, physicsState, physics: physicsState };
  }
  host = { currentView: 'overview', devices, devicesEnabled: {} };
  net = new X.MobilityNetwork(host, members);
  net.setCouplingEnabled(true);
  [home, scooter, wheel, tank] = ['home-solar', 'e-scooter', WHEEL, TANK].map((id) => devices[id].physicsState);
}

/** Mostly at night, when the sun does not shine: more than the house at times, less at others. */
const gust = ({ hour }) => (hour < 7 || hour > 19 ? 2600 : 300);
const heat = ({ hour }) => (hour > 1 && hour < 5 ? -1800 : -120);
let wheelMember, tankMember;

beforeEach(() => {
  wheelMember = member(WHEEL, gust);
  tankMember = member(TANK, heat);
  boot([...X.MEMBERS, wheelMember, tankMember]);
});

const simHours = () => home.homeSolarDay * 24 + home.homeSolarHour;
const step = (drive = 1, dt = 1 / 60) => net.step({ simSteps: [dt], drive, replayLocked: false, useWasm: false, held: false });
function runHours(hours, each, drive = 1) {
  const end = simHours() + hours;
  for (let i = 0; simHours() < end - 1e-9; i++) {
    step(drive);
    each?.();
    assert.ok(i < 200_000, 'the simulated clock is stuck');
  }
}
const near = (a, b, what, tol = EXACT_KWH) => assert.ok(Math.abs(a - b) <= tol, `${what}: ${a} vs ${b}`);
const booked = (...keys) => keys.reduce((sum, k) => sum + home[`homeLedger${k}Kwh`], 0);
const flows = () => new Map(X.ledger.mobilityLedger(net.pair()).house.map((f) => [f.id, f.kwh]));

describe('four benches on one bus', () => {
  for (const [name, soc, drive] of [['empty, clear', 0.1, 1], ['half full, overcast', 0.5, 0], ['full, clear', 1, 1]]) {
    it(`closes over a full day (home battery ${name})`, () => {
      home.homeSolarSoc = soc;
      home.homeSolarHour = 0;
      net.resetLedger();
      const meter = { pv: 0, load: 0, gridIn: 0, gridOut: 0 };
      runHours(24, () => {
        const h = home.homeSolarClockScale / 60 / 3.6e6;
        meter.pv += home.homeSolarPvW * h;
        meter.load += home.homeSolarLoadW * h;
        meter.gridIn += Math.max(0, home.homeSolarGridW) * h;
        meter.gridOut += Math.max(0, -home.homeSolarGridW) * h;
      }, drive);

      const sinks = ['House', 'Battery', 'Grid', 'Scooter', 'Tank'];
      const loads = ['House', 'Scooter', 'Tank'];
      near(flows().get('homeResidual'), 0, 'house residual');
      near(booked(...sinks.map((s) => `Pv${s}`)), meter.pv, 'PV');
      near(booked(...sinks.map((s) => `Wheel${s}`)), wheel.startKwh - wheel.kwh, 'the wheel gave what the bus booked');
      near(booked('PvTank', 'WheelTank', 'BatteryTank', 'GridTank'), tank.kwh - tank.startKwh, 'the tank got what the bus booked');
      near(booked('PvScooter', 'WheelScooter', 'BatteryScooter', 'GridScooter') * X.CHARGER.efficiency, scooter.scooterLedgerChargerKwh, 'charger');
      near(booked(...loads.map((s) => `Grid${s}`)), meter.gridIn, 'grid import');
      near(booked('PvGrid', 'WheelGrid'), meter.gridOut, 'grid export');
      near(booked(...['Pv', 'Wheel', 'Battery', 'Grid'].flatMap((s) => loads.map((k) => s + k))), meter.load, 'every load');
      for (const [id, kwh] of flows()) if (!/^home/.test(id)) assert.ok(kwh >= 0, `${id} = ${kwh}`);
      assert.ok(wheel.startKwh - wheel.kwh > 20 && tank.kwh > 5 && meter.pv > 1, 'every bench took part');
    });
  }

  it('shares each source between the loads, and each sink between the sources, in proportion', () => {
    home.homeSolarHour = 12;
    home.homeSolarSoc = 0.5;
    net.resetLedger();
    step();
    const sun = booked('PvHouse', 'PvScooter', 'PvTank', 'PvBattery', 'PvGrid');
    const wind = booked('WheelHouse', 'WheelScooter', 'WheelTank', 'WheelBattery', 'WheelGrid');
    for (const sink of ['House', 'Tank', 'Battery']) {
      near(booked(`Wheel${sink}`) / booked(`Pv${sink}`), wind / sun, `${sink}: wheel over solar`, 1e-9);
    }
    near(booked('PvTank') / booked('PvHouse', 'PvTank', 'PvScooter'), home.testTankW / home.homeSolarLoadW, 'the tank’s share of the load', 1e-9);
  });

  it('lets the second source charge the battery and feed the scooter at night', () => {
    home.homeSolarHour = 0;
    home.homeSolarSoc = 0.1;
    scooter.scooterSoc = 0.3;
    net.resetLedger();
    runHours(0.9);
    assert.equal(booked('PvHouse', 'PvBattery', 'PvScooter'), 0);
    assert.ok(booked('WheelBattery') > 0.5 && booked('WheelScooter') > 0.1);
    assert.equal(booked('GridScooter'), 0);
  });
});

describe('one clock, one stepper', () => {
  it('advances every plant alike, at the slowest scale a member asks for', () => {
    const { parked, riding } = X.MOBILITY_CLOCK;
    home.homeSolarHour = 6;
    let t = simHours();
    let s = wheel.simS;
    const seen = new Set();
    runHours(12, () => {
      const scale = home.homeSolarClockScale;
      seen.add(scale);
      assert.deepEqual([scooter.scooterClockScale, wheel.clock, tank.clock], [scale, scale, scale]);
      near((simHours() - t) * 3600, wheel.simS - s, 'house and wheel', 1e-6);
      near(wheel.simS, tank.simS, 'wheel and tank', 0);
      t = simHours();
      s = wheel.simS;
    });
    assert.deepEqual([...seen].toSorted((a, b) => a - b), [riding, parked], 'the ride slows the whole bus');
  });

  it('runs in any member’s focus and pauses as one elsewhere', () => {
    for (const view of ['overview', 'home-solar', 'e-scooter', WHEEL, TANK]) {
      host.currentView = view;
      assert.equal(net.owns(view), view !== 'overview');
      const was = simHours();
      step();
      assert.ok(simHours() > was, view);
    }
    host.currentView = 'kelvin';
    const was = [simHours(), wheel.simS, tank.simS];
    step();
    assert.deepEqual([simHours(), wheel.simS, tank.simS], was);
  });

  it('takes a port’s sign from its role: a source cannot draw, a load cannot feed', () => {
    boot([member(WHEEL, () => -500), member(TANK, () => 500)]);
    step();
    assert.equal(home.testWheelW, 0);
    assert.equal(home.testTankW, 0);
  });
});

describe('joining and leaving', () => {
  it('hands back one member and keeps the others’ day', () => {
    runHours(30);
    const day = home.homeSolarDay;
    const soc = scooter.scooterSoc;
    assert.ok(home.testWheelW > 0 && day > 0);

    host.devicesEnabled[WHEEL] = false;
    net.setCouplingEnabled(true);
    assert.equal(wheelMember.left, 1);
    assert.deepEqual([wheel.clock, wheel._busOwned, home.testWheelW], [null, false, 0]);
    assert.equal(net.owns(WHEEL), false);
    assert.deepEqual([home.homeSolarDay, scooter.scooterSoc, tankMember.left], [day, soc, 0]);
    near(flows().get('homeResidual'), 0, 'its old rows still count');
    step();
    assert.equal(wheelMember.left, 1, 'handed back once');

    // Back again: it starts its own link state, everyone restarts the books, the day goes on.
    const mode = scooter.scooterTripMode;
    host.devicesEnabled[WHEEL] = true;
    net.setCouplingEnabled(true);
    assert.deepEqual([wheelMember.joined, tankMember.joined], [2, 1]);
    assert.deepEqual([home.homeSolarDay, scooter.scooterTripMode, wheel.clock], [day, mode, home.homeSolarClockScale]);
    assert.equal(booked('WheelHouse', 'WheelBattery', 'PvHouse', 'GridHouse'), 0);
    runHours(3);
    near(flows().get('homeResidual'), 0, 'house residual');
  });

  it('runs without the scooter', () => {
    host.devicesEnabled['e-scooter'] = false;
    step();
    assert.equal(net.pair(), null);
    assert.equal(scooter.scooterClockScale, null);
    assert.equal(net.owns('home-solar'), true);
    runHours(5);
    assert.ok(booked('WheelHouse') > 0);
    net.resetLedger();
    assert.equal(booked('WheelHouse'), 0, 'the books can still be restarted');
  });

  it('lets go of everyone when it is switched off or no member is left', () => {
    const free = () => {
      assert.deepEqual([home.homeSolarClockScale, scooter.scooterClockScale, wheel.clock, tank.clock], [null, null, null, null]);
      assert.deepEqual([home, scooter, wheel, tank].map((s) => !!s._busOwned), [false, false, false, false]);
      assert.deepEqual([home.homeSolarScooterW, home.testWheelW, home.testTankW], [0, 0, 0]);
    };
    step();
    net.setCouplingEnabled(false);
    free();
    net.setCouplingEnabled(true);
    step();
    host.devicesEnabled = { 'e-scooter': false, [WHEEL]: false, [TANK]: false };
    step();
    free();
  });

  it('refuses a member with no port', () => {
    assert.throws(() => new X.MobilityNetwork(host, [member('kelvin', () => 0)]), /kelvin has no acPort/);
  });
});

describe('ledger and Sankey', () => {
  it('show every source and every load by itself', () => {
    runHours(24);
    const books = X.ledger.mobilityLedger(net.pair());
    const labels = [...books.house, ...books.scooter].map((f) => f.label);
    for (const label of ['Solar → house', 'Flywheel → house', 'Flywheel → grid (exported)', 'Home battery → water', 'Flywheel, by charger → scooter']) {
      assert.ok(labels.includes(label), label);
    }
    for (const [chart, list] of [[X.houseChart(), books.house], [X.scooterChart(), books.scooter]]) {
      const drawn = Object.keys(chart.ends);
      assert.deepEqual(drawn.toSorted(), list.filter((f) => !f.note).map((f) => f.id).toSorted());
      const boxes = Object.keys(chart.nodes);
      assert.deepEqual(chart.columns.flat().filter((id) => !drawn.includes(id)).toSorted(), boxes.toSorted());
      const spec = { columns: chart.columns, flows: drawn.map((id) => ({ id, from: chart.ends[id][0], to: chart.ends[id][1], value: 1 })) };
      const { ribbons } = X.layoutSankey(spec, { width: 600, height: 230, marginX: 118, gap: 26, laneGap: 6, nodeWidth: 10, full: 20 });
      assert.equal(ribbons.size, drawn.length);
      for (const [id, d] of ribbons) assert.doesNotMatch(d, /NaN|undefined/, id);
    }
    assert.equal(X.houseChart().nodes['load:Tank'].label, 'Hot water');
  });
});
