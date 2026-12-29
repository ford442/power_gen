import { frameVibrationOffset } from '../../seg-frame-model';
import { MATERIAL_COIL_FORMER, MATERIAL_LAB_BASE, MATERIAL_STRUCTURAL } from '../material-roles';
import type { DeviceInstanceLike, DevicePlugin, SegLayout } from '../types';
import { computeRollerPositionsXZ, computeSEGLayout, MAX_ROLLERS } from '../../seg-layout';
import { displaySegPhase, displaySegSlip, packRingPhases, ringOrbitAngle } from '../../seg-kinematics';
import { computePickupCoilEnergies, computeSegCoilLayout, SEG_PICKUP_COIL_COUNT, type SegCoilLayout } from '../../seg-coil-layout';

/**
 * Per-frame upload staging, reused. `queue.writeBuffer` copies at call time,
 * so one set serves every frame (and every SEG instance); each array is fully
 * rewritten before each write.
 */
const scratch = {
  roller: new Float32Array(12),
  rollerXZ: new Float32Array(MAX_ROLLERS * 2),
  pickupRaw: new Float32Array(SEG_PICKUP_COIL_COUNT),
  advect: new Float32Array(8),
  tracer: new Float32Array(8),
  frameInst: new Float32Array(12),
  electromagnets: new Float32Array(24 * 8),
  pickups: new Float32Array(24 * 8),
  arcs: new Float32Array(200 * 8)
};

function fill(out: Float32Array, ...values: number[]): Float32Array {
  for (let i = 0; i < values.length; i++) out[i] = values[i];
  return out;
}

let fallbackLayout: SegLayout | null = null;
/** The visualizer's layout, or the default preset before it has one. */
function segLayoutOf(instance: DeviceInstanceLike): SegLayout {
  return instance.visualizer.segLayout ?? (fallbackLayout ??= computeSEGLayout());
}

let coilCache: { layout: SegLayout; coils: SegCoilLayout } | null = null;
/** Coil ring of a layout (cached: layouts are replaced, not mutated). */
export function segCoilsOf(layout: SegLayout): SegCoilLayout {
  if (coilCache?.layout !== layout) coilCache = { layout, coils: computeSegCoilLayout(layout) };
  return coilCache.coils;
}

export const segGetComputeSpeed: NonNullable<DevicePlugin['getComputeSpeed']> = (instance, baseSpeed) => {
  return baseSpeed * (0.15 + 0.85 * (instance.visualizer.segOmega ?? 0));
};

export const segUpdateDynamics: NonNullable<DevicePlugin['updateDynamics']> = (instance) => {
  if (!instance.rollerInstances) return;

  const time = instance.visualizer.time;
  const speedMult = instance.speedMult || 1.0;

  const layout = segLayoutOf(instance);
  instance.visualizer.uploadSegLayoutUniforms?.(instance.physicsState?.segPolarity ?? 1);
  // One phase for the mesh, the plan view, the field sources and the pickup.
  const phase = displaySegPhase(instance.visualizer);

  if (instance.rollerComputeUniformBuffer) {
    const presetVal = instance.visualizer.prototypePreset === 'lab' ? 1.0 : 0.0;
    const u = scratch.roller;
    u[0] = speedMult;
    u[1] = presetVal;
    u[2] = Math.max(0, instance.visualizer.segOmega ?? 0);
    u[3] = 0;
    packRingPhases(phase, layout, u, 4, displaySegSlip(instance.visualizer));
    instance.device.queue.writeBuffer(instance.rollerComputeUniformBuffer, 0, u);
  }
  if (instance.fieldAdvectUniformBuffer && instance.geometry.fieldLineParticles) {
    instance.device.queue.writeBuffer(
      instance.fieldAdvectUniformBuffer, 0,
      fill(scratch.advect, time, speedMult, instance.fieldLineCount, layout.rings.length,
        (layout.rings[0]?.orbitRadiusM ?? 0) * layout.worldScale,
        (layout.rings[1]?.orbitRadiusM ?? 0) * layout.worldScale,
        (layout.rings[2]?.orbitRadiusM ?? 0) * layout.worldScale,
        0)
    );
  }
  if (instance.fluxTracerUniformBuffer) {
    const corona = instance.visualizer.corona ?? 0;
    const segOmega = Math.max(0.02, instance.visualizer.segOmega ?? 0);
    const lineOpacity = 1.0 + instance.energyLevel * 0.55 + corona * 0.45;
    const follow = 1.0 + Math.min(0.35, instance.energyLevel * 0.25 + segOmega * 0.15);
    instance.device.queue.writeBuffer(
      instance.fluxTracerUniformBuffer, 0,
      fill(scratch.tracer, time, phase, 0.016, lineOpacity, 0.055, follow, 0.0, 0.0)
    );
  }

  segUpdateFrameVibration(instance);

  const rollerPositions = computeRollerPositionsXZ(phase, layout, scratch.rollerXZ);
  instance._rollerPositions = rollerPositions;

  segUpdatePickupCoilEnergies(instance, rollerPositions);
  segUpdateElectromagnetCoils(instance);
};

export const segComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance) => {
  const coilMean = instance.coilEnergies && instance.coilEnergies.length
    ? instance.coilEnergies.reduce((sum, v) => sum + v, 0) / instance.coilEnergies.length
    : 0.0;
  const coilNorm = Math.min(1.0, coilMean * 1.6);
  const opOmega = instance.visualizer.segOmega ?? 0;
  const opCorona = instance.visualizer.corona ?? 0;
  return opOmega * 0.45 + coilNorm * 0.30 + instance.pwmEnergyLevel! * 0.25 + opCorona * 0.2;
};

export const segUpdateEffects: NonNullable<DevicePlugin['updateEffects']> = (instance, ctx) => {
  const { budget, energy, time, speedMult, pushParticle, gate } = ctx;
  const coilEnergy = instance.coilEnergies
    ? instance.coilEnergies.reduce((sum, e) => sum + e, 0) / instance.coilEnergies.length
    : 0;
  const opCorona = instance.visualizer.corona ?? 0;
  const coronaStrength = Math.max(0.0, Math.min(1.0,
    opCorona * 0.85 + (speedMult - 1.0) * 0.15 + coilEnergy * 0.5 + Math.pow(energy, 1.4) * 0.6));
  const layout = segLayoutOf(instance);
  const ws = layout.worldScale;
  const coils = segCoilsOf(layout);
  // Radii as shares of the roller envelope, heights of the stator height —
  // the corona hugs the device at any preset's scale.
  const env = coils.envelopeRadius;
  const tall = layout.statorHeightM * ws;
  const coronaCount = Math.floor((28 + budget * 0.55) * coronaStrength);

  for (let i = 0; i < coronaCount; i++) {
    const a = (i / Math.max(1, coronaCount)) * Math.PI * 2 + time * (0.35 + coronaStrength);
    const ring = layout.rings[i % layout.rings.length];
    const radius = ring.orbitRadiusM * ws + Math.sin(i * 2.31 + time) * ring.rollerRadiusM * ws * 0.5;
    const y = (Math.sin(i * 1.93 + time * 1.9) * 0.6 + (Math.random() - 0.5) * 0.25) * (0.8 + coronaStrength * 1.2) * tall;
    pushParticle(Math.cos(a) * radius, y, Math.sin(a) * radius, 2.0 + Math.random());
  }

  const sheathCount = Math.floor(budget * 0.22 * coronaStrength);
  for (let i = 0; i < sheathCount; i++) {
    const a = Math.random() * Math.PI * 2;
    const r = env * (0.3 + Math.random() * 0.75);
    const y = (Math.random() - 0.5) * 1.2 * tall;
    pushParticle(Math.cos(a) * r, y, Math.sin(a) * r, 2.5 + Math.random());
  }

  const burstBase = Math.floor(budget * (0.08 + coronaStrength * 0.35));
  for (let i = 0; i < burstBase; i++) {
    const a = Math.random() * Math.PI * 2;
    const radius = env * (0.45 + Math.random() * 0.5);
    const y = (Math.random() - 0.5) * 1.6 * tall;
    pushParticle(Math.cos(a) * radius, y, Math.sin(a) * radius, 1.0 + Math.random());
  }

  if (coronaStrength > 0.45) {
    const sparkCount = Math.floor(budget * 0.12 * (coronaStrength - 0.45) * 1.8);
    for (let i = 0; i < sparkCount; i++) {
      const a = Math.random() * Math.PI * 2;
      const r = env * (0.35 + Math.random() * 0.8);
      pushParticle(Math.cos(a) * r, (Math.random() - 0.5) * 0.9 * tall, Math.sin(a) * r, 1.0 + Math.random());
    }
  }
  return true;
};

export function segUpdateElectromagnetCoils(instance: DeviceInstanceLike): void {
  if (!instance.electromagnetInstances) return;

  const hw = instance.visualizer.hardwareBridge;
  const em = instance.visualizer.emController;
  const useHardware = hw?.isConnected && (hw.mirrorEnabled || hw.twinMode === 'closed' || hw.twinMode === 'estimate');

  let numCoils = em?.numCoils || 8;
  let coilMask = 0;
  let pwmValues: number[] | null = null;

  let phaseDeg: number;
  if (useHardware) {
    phaseDeg = hw!.actualPhase!;
    numCoils = hw!.config!.numCoils!;
    coilMask = hw!.coilMask || 0;
  } else if (em) {
    // Commutate on the rotor's own angle — the phase the rollers are drawn at.
    phaseDeg = (displaySegPhase(instance.visualizer) * 180 / Math.PI) % 360;
    if (phaseDeg < 0) phaseDeg += 360;
    coilMask = em.computeCoilMask!(phaseDeg, 1);
    pwmValues = em.computePwmValues!(phaseDeg, 1);
  } else {
    instance.pwmEnergyLevel = 0.0;
    return;
  }

  if (useHardware && coilMask === 0 && em) {
    coilMask = em.computeCoilMask!(phaseDeg, 1);
  }

  if (instance._lastCoilCount !== numCoils) {
    instance.geometry.updateElectromagnetLayout?.(numCoils, em?.offsetAngle || 0);
    instance._lastCoilCount = numCoils;
  }

  const maxCoils = 24;
  const instanceData = scratch.electromagnets;
  const radius = segCoilsOf(segLayoutOf(instance)).electromagnet.radius;
  const offsetRad = ((em?.offsetAngle || 0) * Math.PI) / 180;
  const t = instance.visualizer.time;
  const waveSpeed = 3.0;

  for (let i = 0; i < maxCoils; i++) {
    const idx = i * 8;
    if (i < numCoils) {
      const angle = (i / numCoils) * Math.PI * 2 + offsetRad;
      instanceData[idx] = Math.cos(angle) * radius;
      instanceData[idx + 1] = 0.0;
      instanceData[idx + 2] = Math.sin(angle) * radius;
      instanceData[idx + 3] = angle;

      let intensity = 0;
      if (coilMask & (1 << i)) {
        intensity = pwmValues ? (pwmValues[i] / 255) : 1.0;
      }

      const phaseOffset = (i / numCoils) * Math.PI * 2;
      const wave = 0.5 + 0.5 * Math.sin(t * waveSpeed - phaseOffset);
      if (intensity > 0) {
        intensity = intensity * (0.65 + 0.35 * wave);
      } else {
        intensity = wave * 0.06;
      }

      instanceData[idx + 4] = intensity;
      instanceData[idx + 5] = i;
      instanceData[idx + 6] = 0;
      instanceData[idx + 7] = 0;
    } else {
      instanceData[idx] = 0;
      instanceData[idx + 1] = -1000;
      instanceData[idx + 2] = 0;
      instanceData[idx + 3] = 0;
      instanceData[idx + 4] = 0;
      instanceData[idx + 5] = i;
      instanceData[idx + 6] = 0;
      instanceData[idx + 7] = 0;
    }
  }

  if (numCoils > 0) {
    let activeSum = 0;
    for (let i = 0; i < numCoils; i++) activeSum += instanceData[i * 8 + 4];
    instance.pwmEnergyLevel = Math.min(1.0, activeSum / numCoils);
  } else {
    instance.pwmEnergyLevel = 0.0;
  }

  instance.device.queue.writeBuffer(instance.electromagnetInstances, 0, instanceData);
}

export function segUpdatePickupCoilEnergies(
  instance: DeviceInstanceLike,
  rollerXZ?: Float32Array
): void {
  if (!instance.coilInstances) return;

  const numCoils = SEG_PICKUP_COIL_COUNT;
  const layout = segLayoutOf(instance);
  const coils = segCoilsOf(layout);
  const coilRadius = coils.pickup.radius;

  if (!instance.coilEnergies) {
    instance.coilEnergies = new Float32Array(numCoils);
  }

  const raw = computePickupCoilEnergies(
    layout, coils,
    rollerXZ ?? computeRollerPositionsXZ(displaySegPhase(instance.visualizer), layout, scratch.rollerXZ),
    instance.visualizer.segOmega ?? 0,
    scratch.pickupRaw
  );

  // coil-vert.wgsl CoilInstance: position xyz, angle, activeIntensity,
  // coilIndex, pad, pad. Reused across frames (writeBuffer copies at call time).
  const coilInstanceData = scratch.pickups;

  for (let i = 0; i < numCoils; i++) {
    const coilAngle = (i / numCoils) * Math.PI * 2;
    instance.coilEnergies[i] = instance.coilEnergies[i] * 0.9 + raw[i] * 0.1;

    coilInstanceData[i * 8] = Math.cos(coilAngle) * coilRadius;
    coilInstanceData[i * 8 + 1] = 0;
    coilInstanceData[i * 8 + 2] = Math.sin(coilAngle) * coilRadius;
    coilInstanceData[i * 8 + 3] = coilAngle + Math.PI;
    coilInstanceData[i * 8 + 4] = instance.coilEnergies[i];
    coilInstanceData[i * 8 + 5] = i;
    coilInstanceData[i * 8 + 6] = 0;
    coilInstanceData[i * 8 + 7] = 0;
  }

  instance.device.queue.writeBuffer(instance.coilInstances, 0, coilInstanceData);

  if (instance.arcSegments && instance.energyArcEnabled) {
    segUpdateEnergyArcs(instance);
  }
}

export function segUpdateEnergyArcs(instance: DeviceInstanceLike): void {
  if (!instance.arcSegments) return;
  const arcCount = 200;
  const arcData = scratch.arcs;
  const time = instance.visualizer.time;
  const speedMult = instance.speedMult || 1.0;
  // The arcs run in the gap between the outer rollers and the pickup coils,
  // and travel round with the outer ring.
  const layout = segLayoutOf(instance);
  const coils = segCoilsOf(layout);
  const outer = layout.rings[layout.rings.length - 1];
  const sweep = ringOrbitAngle(outer, displaySegPhase(instance.visualizer));
  const jitter = coils.clearance + coils.pickup.meshRadius;
  const reach = coils.pickup.meshRadius * 2;

  for (let i = 0; i < arcCount; i++) {
    const idx = i * 8;
    const arcAngle = (i / arcCount) * Math.PI * 2 + sweep;
    const arcRadius = coils.arcRadius + (Math.random() - 0.5) * jitter;
    const arcHeight = (Math.random() - 0.5) * coils.pickup.meshHeight;

    arcData[idx] = Math.cos(arcAngle) * arcRadius;
    arcData[idx + 1] = arcHeight;
    arcData[idx + 2] = Math.sin(arcAngle) * arcRadius;
    arcData[idx + 3] = Math.cos(arcAngle) * reach;
    arcData[idx + 4] = reach * 0.2;
    arcData[idx + 5] = Math.sin(arcAngle) * reach;
    arcData[idx + 6] = Math.sin(time * 5.0 * speedMult + i * 0.3) * 0.5 + 0.5;
    arcData[idx + 7] = Math.min(1.0, 0.4 + 0.6 * speedMult * 0.2);
  }

  instance.device.queue.writeBuffer(instance.arcSegments, 0, arcData);
}

export function segUpdateFrameVibration(instance: DeviceInstanceLike): void {
  const v = instance.visualizer;
  if (v.segFrameLevel === 'off' || !v.frameStructuralInstanceBuffer) return;

  const statorH = v.segFrameBuffers?.dims?.statorH ?? 0.4;
  const omega = Math.min(1.2, (instance.speedMult || 0) * 0.012 + instance.energyLevel * 0.35);
  const [dx, dy, dz] = frameVibrationOffset(omega, statorH);

  const writeInst = (buf: GPUBuffer | null | undefined, ringIndex: number, color: number[]) => {
    if (!buf) return;
    instance.device.queue.writeBuffer(buf, 0, fill(scratch.frameInst,
      dx, dy, dz,
      ringIndex,
      0, 0, 0, 1,
      color[0], color[1], color[2],
      0.0
    ));
  };

  writeInst(v.frameStructuralInstanceBuffer, MATERIAL_STRUCTURAL, [0.74, 0.76, 0.80]);
  writeInst(v.frameControlInstanceBuffer, MATERIAL_STRUCTURAL, [0.62, 0.64, 0.68]);
  writeInst(v.frameCageInstanceBuffer, MATERIAL_COIL_FORMER, [0.50, 0.54, 0.60]);
  writeInst(v.frameLabBenchInstanceBuffer, MATERIAL_LAB_BASE, [0.42, 0.40, 0.38]);
}
