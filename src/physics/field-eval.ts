/**
 * CPU reference for the field volume (ADR-0017): B (tesla) at a point, summed
 * over a packed FieldSourceList. Mirrors shaders/common/field-sources.wgsl
 * function for function; `npm run test:field-volume` holds the two together
 * (and each kernel against an independent quadrature).
 *
 * Every kernel is exact for its idealised source — no far-field approximation:
 *
 *   dipole     magnetised sphere (core radius rc): dipole outside, uniform
 *              B = μ0·2m / (4π rc³) inside.
 *   segment    finite straight wire, closed-form Biot–Savart, with a wire-radius
 *              core so the field is finite on the wire.
 *   box        uniformly magnetised cuboid via the surface-charge closed form
 *              (H from each charged face), B = μ0 (H + M) inside.
 *   cylinder   axially magnetised cylinder / ideal solenoid, Derby & Olbert
 *              (Am. J. Phys. 78, 229, 2010) with Bulirsch's generalised
 *              complete elliptic integral `cel`.
 *
 * Vacuum only: there is no permeable material anywhere (an iron core is
 * represented by the bench as equivalent ampere-turns — see the catalog row).
 */

import {
  FIELD_KIND_BOX,
  FIELD_KIND_CYLINDER,
  FIELD_KIND_DIPOLE,
  FIELD_KIND_SEGMENT,
  FIELD_MU0,
  FIELD_SOURCE_FLOATS,
  quatRotate,
  quatRotateInv
} from './field-sources';

export { FIELD_MU0 };

const MU0_4PI = FIELD_MU0 / (4 * Math.PI);
const HALF_PI = Math.PI / 2;

export type Vec3Out = [number, number, number];

function dipoleSphere(px: number, py: number, pz: number, s: Float32Array, o: number, out: Vec3Out): void {
  const rx = px - s[o], ry = py - s[o + 1], rz = pz - s[o + 2];
  const mx = s[o + 4], my = s[o + 5], mz = s[o + 6];
  const rc = s[o + 7];
  const r2 = rx * rx + ry * ry + rz * rz;
  if (r2 < rc * rc) {
    const k = (2 * MU0_4PI) / (rc * rc * rc);
    out[0] += k * mx; out[1] += k * my; out[2] += k * mz;
    return;
  }
  const r = Math.sqrt(r2);
  const inv = 1 / r;
  const ux = rx * inv, uy = ry * inv, uz = rz * inv;
  const mdu = mx * ux + my * uy + mz * uz;
  const k = MU0_4PI / (r2 * r);
  out[0] += k * (3 * mdu * ux - mx);
  out[1] += k * (3 * mdu * uy - my);
  out[2] += k * (3 * mdu * uz - mz);
}

function segment(px: number, py: number, pz: number, s: Float32Array, o: number, out: Vec3Out): void {
  const ax = s[o] - px, ay = s[o + 1] - py, az = s[o + 2] - pz;
  const bx = s[o + 4] - px, by = s[o + 5] - py, bz = s[o + 6] - pz;
  const current = s[o + 7];
  const rw = s[o + 8];
  const la = Math.sqrt(ax * ax + ay * ay + az * az);
  const lb = Math.sqrt(bx * bx + by * by + bz * bz);
  const ab = ax * bx + ay * by + az * bz;
  const lalb = la * lb;
  const den = lalb * (lalb + ab + 2 * rw * rw);
  if (!(den > 1e-30)) return;
  const k = (MU0_4PI * current * (la + lb)) / den;
  out[0] += k * (ay * bz - az * by);
  out[1] += k * (az * bx - ax * bz);
  out[2] += k * (ax * by - ay * bx);
}

/** ln(v + r), stable when v is large and negative (r ≈ −v). */
function lnVR(v: number, r: number, uw2: number): number {
  return v >= 0 ? Math.log(v + r + 1e-30) : Math.log(uw2 / (r - v) + 1e-30);
}

/**
 * H/σ of the two charged faces z = ±h.z (σ = +1 on top, −1 on bottom) of a
 * box with half-size h, at local point p: (1/4π) Σ faces Σ corners ±F.
 */
function facePairZ(px: number, py: number, pz: number, hx: number, hy: number, hz: number, out: Vec3Out): void {
  let fx = 0, fy = 0, fz = 0;
  for (let face = 0; face < 2; face++) {
    const sigma = face === 0 ? 1 : -1;
    let w = pz - (face === 0 ? hz : -hz);
    if (Math.abs(w) < 1e-9) w = w < 0 ? -1e-9 : 1e-9;
    for (let i = 0; i < 2; i++) {
      const u = px - (i === 0 ? -hx : hx);
      const si = i === 0 ? 1 : -1;
      for (let j = 0; j < 2; j++) {
        const v = py - (j === 0 ? -hy : hy);
        const sj = j === 0 ? 1 : -1;
        const sgn = sigma * si * sj;
        const r = Math.sqrt(u * u + v * v + w * w);
        fx -= sgn * lnVR(v, r, u * u + w * w);
        fy -= sgn * lnVR(u, r, v * v + w * w);
        fz += sgn * Math.atan2(u * v * Math.sign(w), Math.abs(w) * r);
      }
    }
  }
  const k = 1 / (4 * Math.PI);
  out[0] = fx * k; out[1] = fy * k; out[2] = fz * k;
}

const faceScratch: Vec3Out = [0, 0, 0];

function box(px: number, py: number, pz: number, s: Float32Array, o: number, out: Vec3Out): void {
  const q = [s[o + 8], s[o + 9], s[o + 10], s[o + 11]];
  const [lx, ly, lz] = quatRotateInv(q, [px - s[o], py - s[o + 1], pz - s[o + 2]]);
  const hx = s[o + 4], hy = s[o + 5], hz = s[o + 6];
  const mx = s[o + 12], my = s[o + 13], mz = s[o + 14];
  let Hx = 0, Hy = 0, Hz = 0;
  const f = faceScratch;
  if (mz !== 0) {
    facePairZ(lx, ly, lz, hx, hy, hz, f);
    Hx += mz * f[0]; Hy += mz * f[1]; Hz += mz * f[2];
  }
  if (mx !== 0) {
    // Permute (x, y, z) → (y, z, x): the x faces become the "z" pair.
    facePairZ(ly, lz, lx, hy, hz, hx, f);
    Hx += mx * f[2]; Hy += mx * f[0]; Hz += mx * f[1];
  }
  if (my !== 0) {
    // (x, y, z) → (z, x, y): the y faces become the "z" pair.
    facePairZ(lz, lx, ly, hz, hx, hy, f);
    Hx += my * f[1]; Hy += my * f[2]; Hz += my * f[0];
  }
  if (Math.abs(lx) < hx && Math.abs(ly) < hy && Math.abs(lz) < hz) {
    Hx += mx; Hy += my; Hz += mz;
  }
  const [wx, wy, wz] = quatRotate(q, [Hx, Hy, Hz]);
  out[0] += FIELD_MU0 * wx; out[1] += FIELD_MU0 * wy; out[2] += FIELD_MU0 * wz;
}

/**
 * Bulirsch's complete elliptic integral
 * cel(kc, p, c, s) = ∫₀^{π/2} (c cos²φ + s sin²φ) / ((cos²φ + p sin²φ) √(cos²φ + kc² sin²φ)) dφ,
 * twice: cel(kc, 1, 1, −1) into out[0] and cel(kc, γ², 1, γ) into out[1]. The
 * two share their modulus and so one iteration, with a fixed cap so the WGSL
 * twin has the same loop.
 */
export function celPair(kcIn: number, gamma: number, out: number[]): void {
  const errtol = 1e-7;
  let k = Math.max(Math.abs(kcIn), 1e-7);
  let p0 = 1, p1 = Math.max(Math.abs(gamma), 1e-7);
  let s0 = -1, s1 = gamma < 0 ? -1 : 1;
  let c0 = 1 + s0 / p0, c1 = 1 + s1 / p1;
  let g0 = k / p0, g1 = k / p1;
  s0 = 2 * (s0 + g0); s1 = 2 * (s1 + g1);
  p0 = g0 + p0; p1 = g1 + p1;
  let last = 1;
  let em = k + 1;
  let kk = k;
  for (let it = 0; it < 24; it++) {
    if (!(Math.abs(last - k) > last * errtol)) break;
    k = 2 * Math.sqrt(kk);
    kk = k * em;
    const f0 = c0, f1 = c1;
    c0 = c0 + s0 / p0; c1 = c1 + s1 / p1;
    g0 = kk / p0; g1 = kk / p1;
    s0 = 2 * (s0 + f0 * g0); s1 = 2 * (s1 + f1 * g1);
    p0 = g0 + p0; p1 = g1 + p1;
    last = em;
    em = k + em;
  }
  out[0] = HALF_PI * (s0 + c0 * em) / (em * (em + p0));
  out[1] = HALF_PI * (s1 + c1 * em) / (em * (em + p1));
}

/**
 * The first three terms (l = 1, 3, 5) of a cylinder's axial multipole series,
 * bore included: its coefficients are packed with the source. From three times
 * √(a² + b²) out they are within 0.5 % of the closed form for any shape, 0.1 %
 * for one as long as it is wide, at the cost of a dipole.
 */
function cylinderFar(dx: number, dy: number, dz: number, s: Float32Array, o: number, z: number, r2: number, out: Vec3Out): void {
  const c2 = z * z / r2;
  const q3 = s[o + 13] / r2;
  const q5 = s[o + 14] / (r2 * r2);
  // B = k [Σ q ((l + 1) P/c + P′) c r̂ − Σ q P′ axis], P the Legendre polynomials of c = cos θ.
  const d3 = 7.5 * c2 - 1.5;
  const d5 = (39.375 * c2 - 26.25) * c2 + 1.875;
  const radial = 3 + q3 * (4 * (2.5 * c2 - 1.5) + d3) + q5 * (6 * ((7.875 * c2 - 8.75) * c2 + 1.875) + d5);
  const axial = 1 + q3 * d3 + q5 * d5;
  const k = s[o + 12] / (r2 * Math.sqrt(r2));
  const kr = k * radial * z / r2;
  out[0] += kr * dx - k * axial * s[o + 4];
  out[1] += kr * dy - k * axial * s[o + 5];
  out[2] += kr * dz - k * axial * s[o + 6];
}

const celP = [0, 0], celM = [0, 0];

/** Adds `sign` × (Bρ, Bz) / (μ0 K / π) of a solid cylinder of radius a, half-length b. */
function cylinderSolid(rho: number, z: number, a: number, b: number, sign: number, out: number[]): void {
  const zp = z + b, zm = z - b;
  const apr = a + rho, amr = a - rho;
  const dp = Math.sqrt(zp * zp + apr * apr);
  const dm = Math.sqrt(zm * zm + apr * apr);
  const gamma = amr / apr;
  celPair(Math.sqrt(zp * zp + amr * amr) / dp, gamma, celP);
  celPair(Math.sqrt(zm * zm + amr * amr) / dm, gamma, celM);
  out[0] += sign * a * (celP[0] / dp - celM[0] / dm);
  out[1] += sign * a * (zp * celP[1] / dp - zm * celM[1] / dm) / apr;
}

const cylScratch = [0, 0];

function cylinder(px: number, py: number, pz: number, s: Float32Array, o: number, out: Vec3Out): void {
  const dx = px - s[o], dy = py - s[o + 1], dz = pz - s[o + 2];
  const ax = s[o + 4], ay = s[o + 5], az = s[o + 6];
  const b = s[o + 8];
  const z = dx * ax + dy * ay + dz * az;
  const far2 = s[o + 10];
  if (far2 > 0) {
    const r2 = dx * dx + dy * dy + dz * dz;
    if (r2 > far2) return cylinderFar(dx, dy, dz, s, o, z, r2, out);
  }
  const rxv = dx - z * ax, ryv = dy - z * ay, rzv = dz - z * az;
  const rho = Math.sqrt(rxv * rxv + ryv * ryv + rzv * rzv);
  const f = cylScratch;
  f[0] = 0; f[1] = 0;
  cylinderSolid(rho, z, s[o + 7], b, 1, f);
  if (s[o + 11] > 0) cylinderSolid(rho, z, s[o + 11], b, -1, f);
  const B0 = FIELD_MU0 * s[o + 9] / Math.PI;
  const Bz = B0 * f[1];
  out[0] += Bz * ax; out[1] += Bz * ay; out[2] += Bz * az;
  if (rho > 1e-9) {
    const inv = B0 * f[0] / rho;
    out[0] += rxv * inv; out[1] += ryv * inv; out[2] += rzv * inv;
  }
}

/**
 * B (T) at point (x, y, z) in metres from `count` packed sources.
 * Writes into `out` (overwritten) and returns it.
 */
export function evaluateFieldT(
  x: number,
  y: number,
  z: number,
  sources: Float32Array,
  count: number,
  out: Vec3Out = [0, 0, 0]
): Vec3Out {
  out[0] = 0; out[1] = 0; out[2] = 0;
  for (let i = 0; i < count; i++) {
    const o = i * FIELD_SOURCE_FLOATS;
    const kind = sources[o + 3];
    if (kind === FIELD_KIND_DIPOLE) dipoleSphere(x, y, z, sources, o, out);
    else if (kind === FIELD_KIND_SEGMENT) segment(x, y, z, sources, o, out);
    else if (kind === FIELD_KIND_BOX) box(x, y, z, sources, o, out);
    else if (kind === FIELD_KIND_CYLINDER) cylinder(x, y, z, sources, o, out);
  }
  return out;
}
