/**
 * The magnetic force between a SEG roller and its rings (docs/SEG_GEOMETRY.md →
 * Magnetic hold, ADR-0024).
 *
 * Every magnet is a rigid annulus magnetised along the vertical axis. The ring
 * field is exact (the `cylinder` kernel of field-eval.ts, outer minus inner);
 * the force is that field integrated over the magnetic charge ±Br/μ0 on the
 * roller's two end faces. A point dipole would be wrong at a 3 mm gap.
 *
 * Not modelled: other rollers, iron, demagnetisation, the 5 % recoil
 * permeability. Used by the codegen (generated/seg-forces.*), tests and lazy
 * chunks: the plant itself reads the generated table.
 */
import type { SegLayout, SegLayoutRing } from '../devices/types';
import { ringMaterials } from '../seg-ring-materials';
import { FIELD_MU0, evaluateFieldT, type Vec3Out } from './field-eval';
import { FieldSourceList } from './field-sources';

/** An annulus magnetised along the vertical axis. */
export interface MagnetBody {
  innerM: number;
  outerM: number;
  heightM: number;
  remanenceT: number;
}

export interface SegRingMagnets {
  /** Rollers in the ring (the full count, whatever is drawn). */
  count: number;
  orbitRadiusM: number;
  rollerRadiusM: number;
  /** The magnet in the stator ring and in one roller. */
  stator: MagnetBody;
  roller: MagnetBody;
  /** One whole roller, all its layers, kg. */
  rollerMassKg: number;
  /** Its spin inertia over m·r² (0.5 for a solid cylinder). */
  spinInertiaRatio: number;
}

/** The magnets and masses of a layout, from the layer table (generated/seg-layers.ts). */
export function segRingMagnets(layout: SegLayout): SegRingMagnets[] {
  const body = (ring: SegLayoutRing, part: 'stator' | 'rollers'): MagnetBody => {
    const magnet = ringMaterials(layout, ring, part).layers.find((l) => l.remanenceT !== null)!;
    return {
      innerM: magnet.innerM,
      outerM: magnet.outerM,
      heightM: part === 'stator' ? ring.statorHeightM : ring.rollerHeightM,
      remanenceT: magnet.remanenceT!
    };
  };
  return layout.rings.map((ring) => {
    const rollers = ringMaterials(layout, ring, 'rollers');
    // An annulus has I = m (ri² + ro²) / 2.
    const inertia = rollers.layers.reduce((s, l) => s + l.massKg * (l.innerM ** 2 + l.outerM ** 2) / 2, 0);
    return {
      count: ring.fullCount,
      orbitRadiusM: ring.orbitRadiusM,
      rollerRadiusM: ring.rollerRadiusM,
      stator: body(ring, 'stator'),
      roller: body(ring, 'rollers'),
      rollerMassKg: rollers.massKg / ring.fullCount,
      spinInertiaRatio: inertia / (rollers.massKg * ring.rollerRadiusM ** 2)
    };
  });
}

/**
 * An annular magnet as field sources: the outer cylinder minus the bore.
 * `pole` +1 = north up. `farM`: see `FieldSourceList.cylinder`; the force needs none.
 */
export function pushMagnetBody(
  out: FieldSourceList, body: MagnetBody, x: number, y: number, z: number, pole: number, scale = 1, farM = 0
): void {
  const sheet = pole * body.remanenceT / FIELD_MU0;
  const half = body.heightM * scale / 2;
  out.cylinder([x, y, z], [0, 1, 0], body.outerM * scale, half, sheet, farM);
  if (body.innerM > 0) out.cylinder([x, y, z], [0, 1, 0], body.innerM * scale, half, -sheet, farM);
}

/** B (T) at a point in metres, ring axis at the origin, y up. */
export type RingField = (x: number, y: number, z: number, out: Vec3Out) => void;

export function ringField(body: MagnetBody): RingField {
  const list = new FieldSourceList(2);
  pushMagnetBody(list, body, 0, 0, 0, 1);
  return (x, y, z, out) => { evaluateFieldT(x, y, z, list.data, list.count, out); };
}

/** Gauss–Legendre nodes and weights on [−1, 1]. */
function gaussLegendre(n: number): [number, number][] {
  return Array.from({ length: n }, (_, i) => {
    let x = Math.cos(Math.PI * (i + 0.75) / (n + 0.5));
    let dp = 1;
    for (let it = 0; it < 50; it++) {
      let p0 = 1;
      let p1 = x;
      for (let k = 2; k <= n; k++) [p0, p1] = [p1, ((2 * k - 1) * x * p1 - (k - 1) * p0) / k];
      dp = n * (x * p1 - p0) / (x * x - 1);
      const dx = p1 / dp;
      x -= dx;
      if (Math.abs(dx) < 1e-15) break;
    }
    return [x, 2 / ((1 - x * x) * dp * dp)];
  });
}

export interface RollerForce {
  /** Toward the ring axis, N. */
  inward: number;
  /** Up, N. */
  up: number;
  /** Along the orbit, N. */
  tangential: number;
}

/**
 * Force on a roller magnetised *against* the ring's field sources (the pole
 * the ring attracts), centred at orbit radius `orbitM` and height `heightM`,
 * at orbit angle `angle`.
 */
export function rollerForce(
  field: RingField, roller: MagnetBody, orbitM: number, heightM = 0, angle = 0, radial = 12, around = 48
): RollerForce {
  const b: Vec3Out = [0, 0, 0];
  const cx = orbitM * Math.cos(angle);
  const cz = orbitM * Math.sin(angle);
  const mid = (roller.outerM + roller.innerM) / 2;
  const half = (roller.outerM - roller.innerM) / 2;
  let fx = 0, fy = 0, fz = 0;
  for (const [node, weight] of gaussLegendre(radial)) {
    const r = mid + half * node;
    const dA = weight * half * r * (2 * Math.PI / around);
    for (let k = 0; k < around; k++) {
      const a = (k + 0.5) * 2 * Math.PI / around;
      const x = cx + r * Math.cos(a);
      const z = cz + r * Math.sin(a);
      for (const face of [1, -1]) {
        field(x, heightM + face * roller.heightM / 2, z, b);
        // North up in the ring means south up in the roller.
        fx -= face * b[0] * dA;
        fy -= face * b[1] * dA;
        fz -= face * b[2] * dA;
      }
    }
  }
  const charge = roller.remanenceT / FIELD_MU0;
  return {
    inward: -(fx * Math.cos(angle) + fz * Math.sin(angle)) * charge,
    up: fy * charge,
    tangential: (fz * Math.cos(angle) - fx * Math.sin(angle)) * charge
  };
}

/**
 * Roller `ring`'s force from every ring, split by polarity: rings an even
 * number of places away keep its own ring's pole, the odd ones turn over with
 * the polarity setting. Alternating rings give `even − odd`, equal ones `even + odd`.
 */
export function splitForce(
  fields: readonly RingField[], magnets: readonly SegRingMagnets[], ring: number, outwardM = 0, heightM = 0
): { even: RollerForce; odd: RollerForce; own: RollerForce } {
  const sum = (): RollerForce => ({ inward: 0, up: 0, tangential: 0 });
  const out = { even: sum(), odd: sum(), own: sum() };
  const m = magnets[ring];
  fields.forEach((field, k) => {
    const f = rollerForce(field, m.roller, m.orbitRadiusM + outwardM, heightM);
    if (k === ring) out.own = f;
    const part = (k - ring) % 2 === 0 ? out.even : out.odd;
    part.inward += f.inward;
    part.up += f.up;
    part.tangential += f.tangential;
  });
  return out;
}
