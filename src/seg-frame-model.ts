// ============================================================================
// SEG Frame / Support Structure Model
// ============================================================================
// Layout-scaled mechanical housing: lab bench, mounting stand, radial columns,
// outer stator collars, control box, cable glands, cooling vents, safety cage.
//
// Toggle via URL ?frame=full|minimal|off or debug panel "SEG frame" select.

import type { SegLayout, SegLayoutRing, MeshBuffers } from './devices/types';
import { labConfigFor } from './config/lab-config';
import { SEG_CAGE_RADIUS_RATIO } from './seg-coil-layout';
import { generateDiscWithUVs } from './visualizer/primitives';

export type SegFrameLevel = 'off' | 'minimal' | 'full';

export const SEG_FRAME_LEVELS: { off: 0; minimal: 1; full: 2 } = {
  off: 0,
  minimal: 1,
  full: 2
};

/**
 * Parse frame visibility from URL / window override.
 */
export function parseSegFrameLevel(params?: URLSearchParams): SegFrameLevel {
  const r = labConfigFor(params);
  if (r.sources.frame !== 'default') return r.config.frame;
  if (typeof window !== 'undefined' && window.SEG_FRAME_LEVEL) {
    const w = String(window.SEG_FRAME_LEVEL).toLowerCase();
    if (w in SEG_FRAME_LEVELS) return w as SegFrameLevel;
  }
  return 'full';
}

/**
 * Outer roller orbit the SEG CAD props are authored around (their generators:
 * scripts/generate-seg-*-glb.mjs). They fit a layout by its orbit, not by its
 * metres-to-scene `worldScale`, which says nothing about the assembly's size.
 */
export const SEG_CAD_REF_ORBIT = 5.5;

/** Per-ring radii, scaled to world units. */
export interface FrameRingOrbit {
  orbit: number;
  statorOuter: number;
  statorInner: number;
}

/** Layout-derived anchor points for frame placement (device-local space). */
export interface FrameDimensions {
  ws: number;
  statorH: number;
  outerR: number;
  innerR: number;
  /** Outermost radius a roller reaches; nothing fixed may stand inside it at roller height. */
  rollerEnvelopeR: number;
  /** Half the tallest roller: rollers fill ±this about y = 0. */
  rollerHalfH: number;
  /** Size module of brackets, boxes and bars — follows the assembly's radius, not the stator section. */
  unit: number;
  /** Safety cage / column circle, clear of the rollers. */
  cageR: number;
  basePlateRadius: number;
  baseHeight: number;
  baseCenterY: number;
  baseBottomY: number;
  baseTopY: number;
  /** Carrier plate the shaft and stator pedestals stand on, just under the rollers. */
  carrierTopY: number;
  carrierThickness: number;
  carrierRadius: number;
  /** Centre plane of the stator rings (and of the rollers). */
  statorY: number;
  benchTopY: number;
  benchThickness: number;
  standHeight: number;
  /** Top plate: an open rim, low enough that it hides no roller from the default camera. */
  plateY: number;
  topPlateInnerR: number;
  topPlateOuterR: number;
  shaftR: number;
  shaftTopY: number;
  ringOrbits: FrameRingOrbit[];
}

/**
 * Layout-derived anchor points for frame placement (device-local space).
 */
export function computeFrameDimensions(layout: SegLayout): FrameDimensions {
  const ws = layout.worldScale;
  const statorH = layout.statorHeightM * ws;
  const outerR = layout.outerRadiusM * ws;
  const basePlateRadius = layout.basePlateRadiusM * ws;
  const unit = outerR * 0.137;
  const rollerEnvelopeR = Math.max(...layout.rings.map((r) => r.orbitRadiusM + r.rollerRadiusM)) * ws;
  const rollerHalfH = Math.max(...layout.rings.map((r) => r.rollerHeightM)) * ws * 0.5;
  const cageR = rollerEnvelopeR * SEG_CAGE_RADIUS_RATIO;
  // Stack downwards from the rollers: carrier plate, base plate, stand, bench.
  const carrierTopY = -rollerHalfH - unit * 0.2;
  const carrierThickness = unit * 0.35;
  const baseHeight = unit * 0.45;
  const baseTopY = carrierTopY - carrierThickness;
  const baseCenterY = baseTopY - baseHeight * 0.5;
  const baseBottomY = baseTopY - baseHeight;
  const statorY = layout.rings[0].statorY * ws;
  const benchTopY = baseBottomY - outerR * 0.55;
  const benchThickness = unit * 0.35;
  const standHeight = baseBottomY - benchTopY;
  const plateY = rollerHalfH + unit * 0.5;

  return {
    ws,
    statorH,
    outerR,
    innerR: layout.innerRadiusM * ws,
    rollerEnvelopeR,
    rollerHalfH,
    unit,
    cageR,
    basePlateRadius,
    baseHeight,
    baseCenterY,
    baseBottomY,
    baseTopY,
    carrierTopY,
    carrierThickness,
    carrierRadius: cageR * 1.02,
    statorY,
    benchTopY,
    benchThickness,
    standHeight,
    plateY,
    topPlateInnerR: rollerEnvelopeR * 1.07,
    topPlateOuterR: cageR * 1.04,
    shaftR: layout.shaftRadiusM * ws,
    shaftTopY: rollerHalfH + unit * 0.6,
    ringOrbits: layout.rings.map((r: SegLayoutRing) => ({
      orbit: r.orbitRadiusM * ws,
      statorOuter: r.statorOuterM * ws,
      statorInner: r.statorInnerM * ws
    }))
  };
}

// ---------------------------------------------------------------------------
// Mesh builder (position + normal + uv, 8 floats per vertex)
// ---------------------------------------------------------------------------

interface RawMesh {
  vertices: Float32Array<ArrayBuffer>;
  indices: Uint16Array<ArrayBuffer>;
}

class MeshBuilder {
  positions: number[] = [];
  normals: number[] = [];
  uvs: number[] = [];
  indices: number[] = [];

  appendMesh(verts: Float32Array, idx: Uint16Array): void {
    const base = this.positions.length / 3;
    for (let i = 0; i < verts.length; i += 8) {
      this.positions.push(verts[i], verts[i + 1], verts[i + 2]);
      this.normals.push(verts[i + 3], verts[i + 4], verts[i + 5]);
      this.uvs.push(verts[i + 6], verts[i + 7]);
    }
    for (let i = 0; i < idx.length; i++) {
      this.indices.push(idx[i] + base);
    }
  }

  appendBox(cx: number, cy: number, cz: number, width: number, height: number, depth: number): void {
    const w = width * 0.5;
    const h = height * 0.5;
    const d = depth * 0.5;
    const faces: [number[], number[], number[], number[], number[]][] = [
      // +Z front
      [[-w, -h, d], [w, -h, d], [w, h, d], [-w, h, d], [0, 0, 1]],
      // -Z back
      [[w, -h, -d], [-w, -h, -d], [-w, h, -d], [w, h, -d], [0, 0, -1]],
      // +Y top
      [[-w, h, d], [w, h, d], [w, h, -d], [-w, h, -d], [0, 1, 0]],
      // -Y bottom
      [[w, -h, d], [-w, -h, d], [-w, -h, -d], [w, -h, -d], [0, -1, 0]],
      // +X right
      [[w, -h, d], [w, -h, -d], [w, h, -d], [w, h, d], [1, 0, 0]],
      // -X left
      [[-w, -h, -d], [-w, -h, d], [-w, h, d], [-w, h, -d], [-1, 0, 0]]
    ];
    for (const face of faces) {
      const base = this.positions.length / 3;
      const [a, b, c, e, n] = face;
      const corners = [a, b, c, e];
      const uvs = [[0, 0], [1, 0], [1, 1], [0, 1]];
      for (let i = 0; i < 4; i++) {
        this.positions.push(cx + corners[i][0], cy + corners[i][1], cz + corners[i][2]);
        this.normals.push(n[0], n[1], n[2]);
        this.uvs.push(uvs[i][0], uvs[i][1]);
      }
      this.indices.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }

  appendCylinder(cx: number, cy: number, cz: number, radius: number, height: number, segments = 12, axis: 'x' | 'y' = 'y'): void {
    const h2 = height * 0.5;
    const rings: number[][] = [];
    for (const t of [-1, 1]) {
      const ring: number[] = [];
      for (let i = 0; i <= segments; i++) {
        const theta = (i / segments) * Math.PI * 2;
        const c = Math.cos(theta);
        const s = Math.sin(theta);
        let px: number, py: number, pz: number, nx: number, ny: number, nz: number;
        if (axis === 'y') {
          px = cx + c * radius;
          py = cy + t * h2;
          pz = cz + s * radius;
          nx = c; ny = 0; nz = s;
        } else {
          px = cx + t * h2;
          py = cy + c * radius;
          pz = cz + s * radius;
          nx = t; ny = c; nz = s;
        }
        const base = this.positions.length / 3;
        this.positions.push(px, py, pz);
        this.normals.push(nx, ny, nz);
        this.uvs.push(i / segments, t > 0 ? 1 : 0);
        ring.push(base);
      }
      rings.push(ring);
    }
    for (let i = 0; i < segments; i++) {
      const a = rings[0][i];
      const b = rings[1][i];
      const an = rings[0][i + 1];
      const bn = rings[1][i + 1];
      this.indices.push(a, b, an, an, b, bn);
    }
  }

  appendAnnulus(y: number, innerR: number, outerR: number, thickness: number, segments = 48): void {
    const mesh = generateDiscWithUVs(innerR, outerR, thickness, segments);
    for (let k = 1; k < mesh.vertices.length; k += 8) mesh.vertices[k] += y;
    this.appendMesh(mesh.vertices, mesh.indices);
  }

  appendRadialColumn(x1: number, y1: number, z1: number, x2: number, y2: number, z2: number, radius: number, segments = 8): void {
    const dx = x2 - x1;
    const dy = y2 - y1;
    const dz = z2 - z1;
    const len = Math.sqrt(dx * dx + dy * dy + dz * dz) || 1;
    const tx = dx / len;
    const ty = dy / len;
    const tz = dz / len;
    let px: number, py: number, pz: number;
    if (Math.abs(ty) < 0.9) {
      px = tz; py = 0; pz = -tx;
    } else {
      px = 1; py = 0; pz = 0;
    }
    const plen = Math.sqrt(px * px + py * py + pz * pz);
    px /= plen; py /= plen; pz /= plen;
    const qx = ty * pz - tz * py;
    const qy = tz * px - tx * pz;
    const qz = tx * py - ty * px;

    const steps = 4;
    const ringStarts: number[] = [];
    for (let step = 0; step <= steps; step++) {
      const t = step / steps;
      const lx = x1 + dx * t;
      const ly = y1 + dy * t;
      const lz = z1 + dz * t;
      ringStarts.push(this.positions.length / 3);
      for (let i = 0; i <= segments; i++) {
        const phi = (i / segments) * Math.PI * 2;
        const nx = Math.cos(phi) * px + Math.sin(phi) * qx;
        const ny = Math.cos(phi) * py + Math.sin(phi) * qy;
        const nz = Math.cos(phi) * pz + Math.sin(phi) * qz;
        this.positions.push(lx + nx * radius, ly + ny * radius, lz + nz * radius);
        this.normals.push(nx, ny, nz);
        this.uvs.push(i / segments, t);
      }
    }
    for (let step = 0; step < steps; step++) {
      for (let i = 0; i < segments; i++) {
        const a = ringStarts[step] + i;
        const b = ringStarts[step + 1] + i;
        this.indices.push(a, a + 1, b, b, a + 1, b + 1);
      }
    }
  }

  build(): RawMesh {
    const count = this.positions.length / 3;
    const vertices = new Float32Array(count * 8);
    for (let i = 0; i < count; i++) {
      vertices[i * 8] = this.positions[i * 3];
      vertices[i * 8 + 1] = this.positions[i * 3 + 1];
      vertices[i * 8 + 2] = this.positions[i * 3 + 2];
      vertices[i * 8 + 3] = this.normals[i * 3];
      vertices[i * 8 + 4] = this.normals[i * 3 + 1];
      vertices[i * 8 + 5] = this.normals[i * 3 + 2];
      vertices[i * 8 + 6] = this.uvs[i * 2];
      vertices[i * 8 + 7] = this.uvs[i * 2 + 1];
    }
    return { vertices, indices: new Uint16Array(this.indices) };
  }
}

function _upload(device: GPUDevice, data: RawMesh): MeshBuffers {
  const vb = device.createBuffer({
    size: data.vertices.byteLength,
    usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
  });
  device.queue.writeBuffer(vb, 0, data.vertices);
  const ib = device.createBuffer({
    size: data.indices.byteLength,
    usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
  });
  device.queue.writeBuffer(ib, 0, data.indices);
  return { vertexBuffer: vb, indexBuffer: ib, indexCount: data.indices.length };
}

/**
 * Build lab bench slab geometry.
 */
export function buildLabBenchMesh(dims: FrameDimensions): RawMesh {
  const mb = new MeshBuilder();
  const pad = dims.basePlateRadius * 1.15;
  mb.appendBox(0, dims.benchTopY - dims.benchThickness * 0.5, 0, pad * 2, dims.benchThickness, pad * 1.35);
  // Front lip / edge trim
  mb.appendBox(0, dims.benchTopY + dims.benchThickness * 0.15, dims.basePlateRadius * 0.85, pad * 2, dims.benchThickness * 0.12, dims.benchThickness * 0.8);
  return mb.build();
}

/** Base plate, carrier plate and central shaft in one mesh (WebGL2; WebGPU has detailed parts). */
export function buildSegBaseMesh(dims: FrameDimensions): RawMesh {
  const mb = new MeshBuilder();
  const side = dims.basePlateRadius * 2;
  mb.appendBox(0, dims.baseCenterY, 0, side, dims.baseHeight, side);
  mb.appendAnnulus(dims.carrierTopY - dims.carrierThickness * 0.5, 0, dims.carrierRadius, dims.carrierThickness, 64);
  mb.appendAnnulus((dims.carrierTopY + dims.shaftTopY) * 0.5, 0, dims.shaftR, dims.shaftTopY - dims.carrierTopY, 32);
  return mb.build();
}

/**
 * Columns, stator pedestals + tie ring. All of it stays out of the rollers'
 * way: under the stator rings, or outside the roller envelope.
 */
export function buildStructuralFrameMesh(dims: FrameDimensions, level: SegFrameLevel): RawMesh {
  const mb = new MeshBuilder();
  const colR = dims.unit * 0.14;
  const colCount = 8;
  const colOrbit = dims.rollerEnvelopeR * 1.11;

  for (let i = 0; i < colCount; i++) {
    const angle = (i / colCount) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    mb.appendRadialColumn(
      c * colOrbit, dims.carrierTopY, s * colOrbit,
      c * colOrbit, dims.plateY, s * colOrbit,
      colR, 10
    );
    // Foot bracket pad
    mb.appendBox(c * colOrbit, dims.carrierTopY + dims.unit * 0.05, s * colOrbit,
      colR * 4, dims.unit * 0.1, colR * 4);
  }

  // Pedestal under each stator ring, down to the carrier plate
  const statorBottom = dims.statorY - dims.statorH * 0.5;
  for (const ring of dims.ringOrbits) {
    const inset = (ring.statorOuter - ring.statorInner) * 0.2;
    mb.appendAnnulus(
      (statorBottom + dims.carrierTopY) * 0.5,
      ring.statorInner + inset,
      ring.statorOuter - inset,
      statorBottom - dims.carrierTopY,
      48
    );
  }

  // Mid-height tie ring between the columns
  mb.appendAnnulus(dims.statorY, colOrbit - colR * 1.5, colOrbit + colR * 1.5, dims.unit * 0.18, 64);

  if (level === 'full') {
    // Access panel hatches on base perimeter
    for (let i = 0; i < 4; i++) {
      const angle = (i / 4) * Math.PI * 2 + Math.PI * 0.25;
      const c = Math.cos(angle);
      const s = Math.sin(angle);
      const pr = dims.basePlateRadius * 0.78;
      mb.appendBox(c * pr, dims.baseCenterY, s * pr, dims.unit * 1.6, dims.baseHeight * 0.55, dims.unit * 0.9);
    }
  }

  return mb.build();
}

/**
 * Control box + terminal strip + cooling vent fins.
 */
export function buildControlBoxMesh(dims: FrameDimensions): RawMesh {
  const mb = new MeshBuilder();
  const u = dims.unit;
  const bw = u * 2.2;
  const bh = u * 1.7;
  const bd = u * 1.5;
  // Rear corner of the base plate: the only spot outside the cage circle.
  const bx = dims.basePlateRadius * 0.98 - bw * 0.5;
  const by = dims.baseTopY + bh * 0.5;
  const bz = -(dims.basePlateRadius * 0.98 - bd * 0.5);

  mb.appendBox(bx, by, bz, bw, bh, bd);

  // Terminal strip (green PCB face)
  mb.appendBox(bx + bw * 0.42, by + bh * 0.15, bz + bd * 0.52, bw * 0.35, bh * 0.55, u * 0.08);

  // Screw terminals
  for (let i = 0; i < 6; i++) {
    mb.appendCylinder(bx + bw * 0.42, by + bh * (0.05 + i * 0.12), bz + bd * 0.58,
      u * 0.045, u * 0.06, 6);
  }

  // Cooling vent fins on side
  for (let i = 0; i < 7; i++) {
    mb.appendBox(bx - bw * 0.52, by - bh * 0.36 + i * bh * 0.12, bz,
      u * 0.04, bh * 0.05, bd * 0.85);
  }

  // Cable gland ports on base edge
  for (let i = 0; i < 4; i++) {
    const angle = (i / 4) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    const gr = dims.basePlateRadius * 0.88;
    mb.appendCylinder(c * gr, dims.baseCenterY - dims.baseHeight * 0.15, s * gr,
      u * 0.12, u * 0.35, 10);
  }

  return mb.build();
}

/**
 * Wireframe-style safety cage (vertical bars + horizontal rings).
 */
export function buildSafetyCageMesh(dims: FrameDimensions): RawMesh {
  const mb = new MeshBuilder();
  const bars = 12;
  const barR = dims.unit * 0.045;
  const cageR = dims.cageR;
  const yBot = dims.carrierTopY;
  const yTop = dims.plateY + dims.unit * 0.4;

  for (let i = 0; i < bars; i++) {
    const angle = (i / bars) * Math.PI * 2;
    const c = Math.cos(angle);
    const s = Math.sin(angle);
    mb.appendRadialColumn(
      c * cageR, yBot, s * cageR,
      c * cageR, yTop, s * cageR,
      barR, 6
    );
  }

  for (const y of [yBot + (yTop - yBot) * 0.15, yTop - dims.unit * 0.15]) {
    mb.appendAnnulus(y, cageR * 0.98, cageR * 1.02, barR * 1.6, 48);
  }

  // Top cap ring
  mb.appendAnnulus(yTop, cageR * 0.98, cageR * 1.02, barR * 2.2, 48);

  return mb.build();
}

/** All GPU buffers for the SEG frame assembly at a given visibility level. */
export interface SegFrameBufferSet {
  level: SegFrameLevel;
  dims: FrameDimensions;
  labBench?: MeshBuffers | null;
  structural?: MeshBuffers | null;
  controlBox?: MeshBuffers | null;
  safetyCage?: MeshBuffers | null;
}

/**
 * Create all GPU buffers for the SEG frame assembly.
 */
export function createSegFrameBuffers(device: GPUDevice, layout: SegLayout, level: SegFrameLevel = 'full'): SegFrameBufferSet {
  if (level === 'off') {
    return { level, dims: computeFrameDimensions(layout) };
  }

  const dims = computeFrameDimensions(layout);
  const result: SegFrameBufferSet = { level, dims };

  result.labBench = _upload(device, buildLabBenchMesh(dims));
  result.structural = _upload(device, buildStructuralFrameMesh(dims, level));

  if (level === 'full') {
    result.controlBox = _upload(device, buildControlBoxMesh(dims));
    result.safetyCage = _upload(device, buildSafetyCageMesh(dims));
  }

  return result;
}

/** Canonical instance record for frame parts (matches enhanced pipeline). */
export function makeFrameInstanceBuffer(device: GPUDevice, ringIndex = 11.0, color: number[] = [0.72, 0.74, 0.78]): GPUBuffer {
  const buf = device.createBuffer({
    size: 48,
    usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
  });
  device.queue.writeBuffer(buf, 0, new Float32Array([
    0, 0, 0,
    ringIndex,
    0, 0, 0, 1,
    color[0], color[1], color[2],
    0.0
  ]));
  return buf;
}

/** Vibration offset from normalized SEG angular velocity. */
export function frameVibrationOffset(segOmega: number, statorH: number): [number, number, number] {
  const amp = Math.min(1, Math.max(0, segOmega - 0.35)) * statorH * 0.012;
  const t = performance.now() * 0.001;
  return [
    Math.sin(t * 47.3) * amp,
    Math.sin(t * 61.7) * amp * 0.35,
    Math.cos(t * 53.1) * amp
  ];
}
