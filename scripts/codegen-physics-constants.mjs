#!/usr/bin/env node
/**
 * codegen-physics-constants.mjs
 *
 * Reads physics/constants.json and emits:
 *   generated/constants.h
 *   generated/constants.wgsl
 *   generated/physics-constants.ts
 *   generated/physics-constants.js
 *   src/shaders/generated/constants.wgsl  (copy for #include)
 *   generated/seg-layers.ts, generated/seg-layer-sources.ts,
 *   src/shaders/generated/seg-layers.wgsl (segLayers — scripts/lib/codegen-seg-layers.mjs)
 *
 * Reads physics/coupling.json (the lab energy-pipe graph, ADR-0004) and emits:
 *   generated/lab-coupling.ts   (EnergyNetwork pipes + colours)
 *   generated/lab-coupling.h    (native --mode energy-network smoke)
 *
 * Usage:
 *   node scripts/codegen-physics-constants.mjs
 *   node scripts/codegen-physics-constants.mjs --check
 */
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { join, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';
import {
  emitSegLayersTs, emitSegLayerSourcesTs, emitSegLayersWgsl, validateSegLayers
} from './lib/codegen-seg-layers.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
const ROOT = join(__dirname, '..');
const SRC_JSON = join(ROOT, 'physics', 'constants.json');
const COUPLING_JSON = join(ROOT, 'physics', 'coupling.json');
const OUT_DIR = join(ROOT, 'generated');
const SHADER_OUT = join(ROOT, 'src', 'shaders', 'generated', 'constants.wgsl');

const CHECK = process.argv.includes('--check');

const HEADER_TS = `/**
 * AUTO-GENERATED from physics/constants.json — do not edit.
 * Regenerate: npm run codegen:constants
 */
`;

const HEADER_H = `// AUTO-GENERATED from physics/constants.json — do not edit.
// Regenerate: npm run codegen:constants
#pragma once
`;

const HEADER_WGSL = `// AUTO-GENERATED from physics/constants.json — do not edit.
// Regenerate: npm run codegen:constants
`;

function loadJson() {
  return JSON.parse(readFileSync(SRC_JSON, 'utf8'));
}

function f32(n) {
  if (typeof n !== 'number') throw new Error(`Expected number, got ${n}`);
  const s = String(n);
  return s.includes('.') || s.includes('e') || s.includes('E') ? `${s}f` : `${s}.0f`;
}

function wgslF32(n) {
  if (typeof n !== 'number') throw new Error(`Expected number, got ${n}`);
  return String(n);
}

const withoutComment = ({ comment: _comment, ...values }) => values;

/** camelCase numbers as `static constexpr double` members. */
const cppDoubles = (values) => Object.entries(values).map(([k, v]) =>
  `  static constexpr double ${k.replace(/([a-z])([A-Z])/g, '$1_$2').toUpperCase()} = ${Number.isInteger(v) ? `${v}.0` : v};`).join('\n');

/** `segDrive` plus the roller heft: the layered roller's inertia over a solid copper one's of the same size. */
function segDriveValues(data) {
  const copper = data.segLayers.layers.find((l) => l.id === 'copper').densityKgM3;
  const heft = data.segLayers.layers.reduce((sum, l) => sum + l.densityKgM3 * (l.rOuter ** 4 - l.rInner ** 4), 0) / copper;
  return { ...withoutComment(data.segDrive), heft: Number(heft.toPrecision(12)) };
}

function emitH(data) {
  const p = data.physical;
  const m = data.segMagnet;
  const pl = data.particleLayouts;
  const w = data.wasmSegDefaults;
  const en = data.energyNetwork;
  const k = data.kelvin;
  const vdg = data.vdg;
  const hall = data.hall;
  const tf = data.transformer;
  const pel = data.peltier;
  const mhd = data.mhd;
  const mag = data.maglev;
  const homo = data.homopolar;
  const lz = data.lorentzSled;
  const jr = data.jumpingRing;
  const hs = hall.carrierProfiles.semiconductor;
  const hm = hall.carrierProfiles.metal;
  const tau = p.PI * 2;

  return `${HEADER_H}
namespace power_gen {

struct PhysicalConstants {
  static constexpr float MU_0       = ${f32(p.MU_0)};
  static constexpr float EPSILON_0  = ${f32(p.EPSILON_0)};
  static constexpr float G          = ${f32(p.G)};
  static constexpr float PI         = ${f32(p.PI)};
  static constexpr float TAU        = ${f32(tau)};
  static constexpr float Br_DEFAULT = ${f32(m.Br)};
  static constexpr float MU_R       = ${f32(m.mu_r)};
  static constexpr float E_CHARGE   = ${f32(p.E_CHARGE)};
  static constexpr float K_B        = ${f32(p.K_B)};
  static constexpr float C          = ${f32(p.C)};
};

struct ParticleLayouts {
  static constexpr int GPU_PARTICLE_BYTES        = ${pl.gpuParticleBytes};
  static constexpr int SIM_PARTICLE_BYTES        = ${pl.simParticleBytes};
  static constexpr int PIPE_PARTICLE_BYTES       = ${pl.pipeParticleBytes};
  static constexpr int FIELD_LINE_PARTICLE_BYTES = ${pl.fieldLineParticleBytes};
  static constexpr int ROLLER_EXPORT_STRIDE      = ${pl.rollerExportStride};
  static_assert(GPU_PARTICLE_BYTES == 16, "GpuParticle must remain 16 bytes (vec3f + phase)");
  static_assert(SIM_PARTICLE_BYTES == 32, "SimParticle must remain 32 bytes (8 floats)");
};

struct WasmSegDefaults {
  static constexpr float PARTICLE_RADII[3] = { ${w.particleRadiiScene.map(f32).join(', ')} };
  static constexpr int MAX_ROLLERS   = ${w.maxRollers};
  static constexpr int MAX_PARTICLES = ${w.maxParticles};
};

/// The SEG drive / drag law (doubles: the plant computes in double, stores float).
struct SegDriveConstants {
${cppDoubles(segDriveValues(data))}
};

/// How the rollers are held to their rings (assumed; ADR-0024).
struct SegHoldConstants {
${cppDoubles(withoutComment(data.segHold))}
};

struct KelvinConstants {
  static constexpr float E_BREAKDOWN_VM = ${f32(k.eBreakdownVm)};
  /// Metres per scene unit on the Kelvin bench. Drop gravity is SI divided by
  /// this; there is no separate scene gravity.
  static constexpr float METRES_PER_SCENE_UNIT = ${f32(k.metresPerSceneUnit)};
  static constexpr float LIQUID_TIME_SCALE     = ${f32(k.liquidTimeScale)};
  static constexpr float JET_SPEED_MAX_MS      = ${f32(k.jetSpeedMaxMS)};
};

struct VdgConstants {
  static constexpr float SPHERE_RADIUS_M     = ${f32(vdg.sphereRadiusM)};
  static constexpr float COLUMN_HEIGHT_M     = ${f32(vdg.columnHeightM)};
  static constexpr float GAP_M               = ${f32(vdg.gapM)};
  static constexpr float BELT_MAX_MPS        = ${f32(vdg.beltMaxMps)};
  static constexpr float BELT_MAX_CURRENT_A  = ${f32(vdg.beltMaxCurrentA)};
  static constexpr float LEAKAGE_R_OHM       = ${f32(vdg.leakageROhm)};
  static constexpr float SPARK_DISCHARGE_FRAC = ${f32(vdg.sparkDischargeFrac)};
  static constexpr float SPARK_DUR_S         = ${f32(vdg.sparkDurS)};
  static constexpr float SPARK_RATE_WINDOW_S = ${f32(vdg.sparkRateWindowS)};
};

struct HallConstants {
  static constexpr float I_MAX_A        = ${f32(hall.iMaxA)};
  static constexpr float B_MAX_T        = ${f32(hall.bMaxT)};
  static constexpr float SMOOTHING_TAU  = ${f32(hall.smoothingTau)};
  static constexpr float N_SEMICONDUCTOR = ${f32(hs.n)};
  static constexpr float T_SEMICONDUCTOR_M = ${f32(hs.tM)};
  static constexpr float N_METAL        = ${f32(hm.n)};
  static constexpr float T_METAL_M      = ${f32(hm.tM)};
};

struct TransformerConstants {
  static constexpr float F_HZ      = ${f32(tf.fHz)};
  static constexpr float NP        = ${f32(tf.np)};
  static constexpr float NS        = ${f32(tf.ns)};
  static constexpr float L1_H      = ${f32(tf.lpH)};
  static constexpr float L2_H      = ${f32(tf.lsH)};
  static constexpr float K_IDEAL   = ${f32(tf.kIdeal)};
  static constexpr float K_LEAKAGE = ${f32(tf.kLeakage)};
  static constexpr float R1_OHM    = ${f32(tf.rpOhm)};
  static constexpr float R2_OHM    = ${f32(tf.rsOhm)};
  static constexpr float R_LOAD_OHM = ${f32(tf.rLoadOhm)};
  static constexpr float V_PEAK    = ${f32(tf.vPrimaryPeak)};
};

struct PeltierConstants {
  static constexpr float SEEBECK_VK          = ${f32(pel.seebeckVK)};
  static constexpr float SEEBECK_SLOPE_VK2   = ${f32(pel.seebeckSlopeVK2)};
  static constexpr float SEEBECK_REF_K       = ${f32(pel.seebeckRefK)};
  static constexpr float COUPLES             = ${f32(pel.couples)};
  static constexpr float R_INTERNAL_OHM      = ${f32(pel.rInternalOhm)};
  static constexpr float CONDUCTANCE_WK      = ${f32(pel.conductanceWK)};
  static constexpr int   LEG_CELLS           = ${pel.legCells};
  static constexpr float LEG_HEAT_CAP_JK     = ${f32(pel.legHeatCapJK)};
  static constexpr float PLATE_HEAT_CAP_JK   = ${f32(pel.plateHeatCapJK)};
  static constexpr float COLD_BLOCK_HEAT_CAP_JK = ${f32(pel.coldBlockHeatCapJK)};
  static constexpr float SINK_HEAT_CAP_JK    = ${f32(pel.sinkHeatCapJK)};
  static constexpr float BLOCK_CONTACT_WK    = ${f32(pel.blockContactWK)};
  static constexpr float SINK_CONTACT_WK     = ${f32(pel.sinkContactWK)};
  static constexpr float SINK_WK             = ${f32(pel.sinkWK)};
  static constexpr float COLD_LEAK_WK        = ${f32(pel.coldLeakWK)};
  static constexpr float I_MAX_A             = ${f32(pel.iMaxA)};
  static constexpr float LOAD_MAX_W          = ${f32(pel.loadMaxW)};
  static constexpr float AMBIENT_K           = ${f32(pel.ambientK)};
  static constexpr float DELTA_T_REF_K       = ${f32(pel.deltaTRefK)};
  static constexpr float CLAMP_BELOW_AMBIENT_K = ${f32(pel.clampBelowAmbientK)};
  static constexpr float CLAMP_ABOVE_AMBIENT_K = ${f32(pel.clampAboveAmbientK)};
};

struct HeronConstants {
  /// Metres per scene unit on the Heron bench. Particle gravity and launch
  /// speed are SI divided by this; there is no separate scene gravity.
  static constexpr float METRES_PER_SCENE_UNIT = ${f32(data.heron.metresPerSceneUnit)};
  static constexpr float LIQUID_TIME_SCALE     = ${f32(data.heron.liquidTimeScale)};
};

struct MhdConstants {
  static constexpr float PUMP_ACCEL_MS2 = ${f32(mhd.pumpAccelMs2)};
  static constexpr float FLOW_U_MAX_MPS = ${f32(mhd.flowUMaxMps)};
  static constexpr float WIDTH_M        = ${f32(mhd.widthM)};
  static constexpr float HALF_GAP_M     = ${f32(mhd.halfGapM)};
  static constexpr float LENGTH_M       = ${f32(mhd.lengthM)};
  static constexpr float SIGMA_SM       = ${f32(mhd.sigmaSm)};
  static constexpr float RHO_KG_M3      = ${f32(mhd.rhoKgM3)};
  static constexpr float NU_M2S         = ${f32(mhd.nuM2s)};
  static constexpr float R_LOAD_OHM     = ${f32(mhd.rLoadOhm)};
  static constexpr float B_FIELD_BASE_T = ${f32(mhd.bFieldBaseT)};
  static constexpr float B_FIELD_SPAN_T = ${f32(mhd.bFieldSpanT)};
};

struct MaglevConstants {
  static constexpr float K_SPRING_NM      = ${f32(mag.kSpringNm)};
  static constexpr float C_DAMP_NSM       = ${f32(mag.cDampNsm)};
  static constexpr float MASS_KG          = ${f32(mag.massKg)};
  static constexpr float GAP_INITIAL_M    = ${f32(mag.gapInitialM)};
  static constexpr float GAP_TARGET_BASE_M = ${f32(mag.gapTargetBaseM)};
  static constexpr float GAP_TARGET_SPAN_M = ${f32(mag.gapTargetSpanM)};
  static constexpr float GAP_MIN_M        = ${f32(mag.gapMinM)};
  static constexpr float GAP_MAX_M        = ${f32(mag.gapMaxM)};
  static constexpr float LIFT_DRIVE_BASE  = ${f32(mag.liftDriveBase)};
  static constexpr float LIFT_DRIVE_SPAN  = ${f32(mag.liftDriveSpan)};
  static constexpr float RPM_MAX          = ${f32(mag.rpmMax)};
  static constexpr float RPM_ERR_BASE     = ${f32(mag.rpmErrBase)};
  static constexpr float RPM_ERR_SPAN     = ${f32(mag.rpmErrSpan)};
};

struct HomopolarConstants {
  static constexpr float DISC_RADIUS_M      = ${f32(homo.discRadiusM)};
  static constexpr float B_AXIAL_T          = ${f32(homo.bAxialT)};
  static constexpr float R_OHM              = ${f32(homo.rOhm)};
  static constexpr float L_HENRY            = ${f32(homo.lHenry)};
  static constexpr float INERTIA_KG_M2      = ${f32(homo.inertiaKgM2)};
  static constexpr float DRAG_NMS_PER_RAD   = ${f32(homo.dragNmsPerRad)};
  static constexpr float TAU_DRIVE_MAX_NM   = ${f32(homo.tauDriveMaxNm)};
  static constexpr float RPM_MAX            = ${f32(homo.rpmMax)};
  static constexpr float TAU_DRIVE_BASE     = ${f32(homo.tauDriveBase)};
  static constexpr float TAU_DRIVE_SPAN     = ${f32(homo.tauDriveSpan)};
  static constexpr float TAU_DRIVE_TANH_GAIN = ${f32(homo.tauDriveTanhGain)};
};

struct LorentzSledConstants {
  static constexpr float RAIL_LENGTH_M        = ${f32(lz.railLengthM)};
  static constexpr float RAIL_GAP_M           = ${f32(lz.railGapM)};
  static constexpr float SLED_MASS_KG         = ${f32(lz.sledMassKg)};
  static constexpr float SUPPLY_V_MAX         = ${f32(lz.supplyVMax)};
  static constexpr float CIRCUIT_R_OHM        = ${f32(lz.circuitROhm)};
  static constexpr float CIRCUIT_L_H          = ${f32(lz.circuitLH)};
  static constexpr float FRICTION_MU          = ${f32(lz.frictionMu)};
  static constexpr float VISCOUS_DAMPING_NSM  = ${f32(lz.viscousDampingNsm)};
  static constexpr float V_EPS_MPS            = ${f32(lz.vEpsMps)};
  static constexpr float FIELD_T_DEFAULT      = ${f32(lz.fieldTDefault)};
  static constexpr float FIELD_T_MAX          = ${f32(lz.fieldTMax)};
  static constexpr float V_MAX_MPS            = ${f32(lz.vMaxMps)};
  static constexpr float I_MAX_A              = ${f32(lz.iMaxA)};
};

/**
 * Thomson jumping ring — AC primary + shorted single-turn ring with height.
 * F_HZ is deliberately absent: the plant reads the lab mains frequency from
 * TransformerConstants::F_HZ so the two benches cannot drift apart.
 */
struct JumpingRingConstants {
  static constexpr float PRIMARY_L_H          = ${f32(jr.primaryLH)};
  static constexpr float PRIMARY_R_OHM        = ${f32(jr.primaryROhm)};
  static constexpr float PRIMARY_V_PEAK       = ${f32(jr.primaryVPeak)};
  static constexpr float RING_L_H             = ${f32(jr.ringLH)};
  static constexpr float RING_R_OHM           = ${f32(jr.ringROhm)};
  static constexpr float RING_MASS_KG         = ${f32(jr.ringMassKg)};
  static constexpr float COUPLING_K0          = ${f32(jr.couplingK0)};
  static constexpr float COUPLING_LAMBDA_M    = ${f32(jr.couplingLambdaM)};
  static constexpr float DRAG_NSM             = ${f32(jr.dragNsm)};
  static constexpr float POLE_HEIGHT_M        = ${f32(jr.poleHeightM)};
  static constexpr float HEIGHT_REF_M         = ${f32(jr.heightRefM)};
  static constexpr float I_PRIMARY_MAX_A      = ${f32(jr.iPrimaryMaxA)};
  static constexpr float I_RING_MAX_A         = ${f32(jr.iRingMaxA)};
};

/** Simulated nameplate watts per SimMode (order-of-magnitude — not metrology). */
struct EnergyNetworkNameplates {
  static constexpr int MODE_COUNT = 13;
  static constexpr float WATTS[MODE_COUNT] = {
    ${f32(en.deviceNameplateWatts.seg)}, ${f32(en.deviceNameplateWatts.heron)}, ${f32(en.deviceNameplateWatts.kelvin)},
    ${f32(en.deviceNameplateWatts.solar)}, ${f32(en.deviceNameplateWatts.peltier)}, ${f32(en.deviceNameplateWatts.mhd)},
    ${f32(en.deviceNameplateWatts.maglev)}, ${f32(en.deviceNameplateWatts.homopolar)},
    ${f32(en.deviceNameplateWatts.transformer)}, ${f32(en.deviceNameplateWatts.vdg)}, ${f32(en.deviceNameplateWatts.hall)},
    ${f32(en.deviceNameplateWatts['lorentz-sled'])}, ${f32(en.deviceNameplateWatts['jumping-ring'])}
  };
};

} // namespace power_gen

// Back-compat alias used throughout sim_core.*
namespace PhysicsConstants {
  static constexpr float MU_0       = power_gen::PhysicalConstants::MU_0;
  static constexpr float EPSILON_0  = power_gen::PhysicalConstants::EPSILON_0;
  static constexpr float G          = power_gen::PhysicalConstants::G;
  static constexpr float PI         = power_gen::PhysicalConstants::PI;
  static constexpr float TAU        = power_gen::PhysicalConstants::TAU;
  static constexpr float Br_DEFAULT = power_gen::PhysicalConstants::Br_DEFAULT;
  static constexpr float MU_R       = power_gen::PhysicalConstants::MU_R;
  static constexpr float E_CHARGE   = power_gen::PhysicalConstants::E_CHARGE;
}
`;
}

function emitWgsl(data) {
  const p = data.physical;
  const m = data.segMagnet;
  const mat = data.materials;
  const k = data.kelvin;
  const h = data.heron;
  const ls = data.ledSolar;
  const pl = data.particleLayouts;
  const magnetization = m.Br / p.MU_0;

  return `${HEADER_WGSL}
// Particle layouts (see docs/PHYSICS_CONSTANTS.md)
// GpuParticle: ${pl.gpuParticleBytes} B | SimParticle: ${pl.simParticleBytes} B

const PI: f32 = ${wgslF32(p.PI)};
const TAU: f32 = ${wgslF32(p.PI * 2)};
const MU_0: f32 = ${wgslF32(p.MU_0)};
const EPSILON_0: f32 = ${wgslF32(p.EPSILON_0)};
const K_B: f32 = ${wgslF32(p.K_B)};
const E_CHARGE: f32 = ${wgslF32(p.E_CHARGE)};
const G: f32 = ${wgslF32(p.G)};
const SPEED_OF_LIGHT: f32 = ${wgslF32(p.C)};

const SEG_BR: f32 = ${wgslF32(m.Br)};
const BR_N52: f32 = SEG_BR;
const SEG_MU_R: f32 = ${wgslF32(m.mu_r)};
const SEG_MAGNETIZATION: f32 = ${wgslF32(magnetization)};

const N_SILICON: f32 = ${wgslF32(mat.siliconRefractiveIndex)};
const N_SILICON_LED: f32 = ${wgslF32(mat.nSiliconLedSolar)};
const N_AIR: f32 = ${wgslF32(mat.nAir)};

const KELVIN_BUCKET_CAP: f32 = ${wgslF32(k.bucketCapacitanceF)};
const KELVIN_DROPLET_CHARGE: f32 = ${wgslF32(k.dropletChargeC)};
const KELVIN_E_BREAKDOWN: f32 = ${wgslF32(k.eBreakdownVm)};

const HERON_RHO_0: f32 = ${wgslF32(h.restDensity)};
const HERON_GAS_CONST: f32 = ${wgslF32(h.gasConstant)};
const HERON_GAMMA: f32 = ${wgslF32(h.gamma)};
const HERON_METRES_PER_SCENE_UNIT: f32 = ${wgslF32(h.metresPerSceneUnit)};

const LED_WALL_PLUG_EFF: f32 = ${wgslF32(ls.wallPlugEfficiency)};
const SOLAR_SI_EFFICIENCY: f32 = ${wgslF32(ls.siEfficiency)};
const PLANCK_J: f32 = ${wgslF32(ls.planckJ)};
`;
}

function emitTs(data) {
  const p = data.physical;
  const m = data.segMagnet;
  const rc = data.segRollerComposite;
  const mat = data.materials;
  const k = data.kelvin;
  const h = data.heron;
  const ls = data.ledSolar;
  const pl = data.particleLayouts;
  const w = data.wasmSegDefaults;
  const scene = data.sceneScaling;
  const en = data.energyNetwork;
  const np = en.deviceNameplateWatts;
  const vdg = data.vdg;
  const hall = data.hall;
  const tf = data.transformer;
  const pel = data.peltier;
  const mhdc = data.mhd;
  const mag = data.maglev;
  const homo = data.homopolar;
  const lz = data.lorentzSled;
  const jr = data.jumpingRing;
  const pc = data.pulseCoil;
  const hv = data.halbachViz;
  const dt = data.dropTube;
  const hs = hall.carrierProfiles.semiconductor;
  const hm = hall.carrierProfiles.metal;

  return `${HEADER_TS}
export const PHYSICAL_CONSTANTS = {
  MU_0: ${p.MU_0},
  EPSILON_0: ${p.EPSILON_0},
  C: ${p.C},
  K_B: ${p.K_B},
  T_ROOM: ${p.T_ROOM},
  E_CHARGE: ${p.E_CHARGE},
  G: ${p.G},
  RHO_WATER: ${p.RHO_WATER},
  PI: ${p.PI},
} as const;

export const SEG_MAGNET = {
  Br: ${m.Br},
  mu_r: ${m.mu_r},
  radius: ${m.radiusM},
  height: ${m.heightM},
  volume: ${m.volumeM3},
  magnetization: ${m.magnetizationAm},
} as const;

export const SEG_CONFIG = {
  numRollers: ${rc.numRollersReference},
  innerRingRadius: ${rc.innerRingRadiusM},
  middleRingRadius: ${rc.middleRingRadiusM},
  outerRingRadius: ${rc.outerRingRadiusM},
  rollerHeight: ${rc.defaultHeightM},
  rollerRadius: ${rc.defaultRadiusM},
  angularSeparation: Math.PI / 6,
} as const;

export const MATERIALS = {
  siliconRefractiveIndex: ${mat.siliconRefractiveIndex},
  nAir: ${mat.nAir},
  nSiliconLedSolar: ${mat.nSiliconLedSolar},
} as const;

export const KELVIN_CONSTANTS = {
  BUCKET_CAPACITANCE_F: ${k.bucketCapacitanceF},
  DROPLET_CHARGE_C: ${k.dropletChargeC},
  E_BREAKDOWN_VM: ${k.eBreakdownVm},
  BUCKET_DISTANCE_M: ${k.bucketDistanceM},
  /** Metres per scene unit on the Kelvin bench: drop paths, gravity, the liquid box. */
  METRES_PER_SCENE_UNIT: ${k.metresPerSceneUnit},
  /** Simulated seconds per displayed second for the drops (docs/FLUIDS.md → Kelvin). */
  LIQUID_TIME_SCALE: ${k.liquidTimeScale},
  /** Drip tip bore, m, and the jet's speed at full drive, m/s. */
  NOZZLE_DIAMETER_M: ${k.nozzleDiameterM},
  JET_SPEED_MAX_MS: ${k.jetSpeedMaxMS},
  /** Water–air surface tension, N/m: the Rayleigh limit on a drop's charge. */
  SURFACE_TENSION_NM: ${k.surfaceTensionNm},
  WATER_DENSITY: ${k.waterDensity},
} as const;

export const HERON_CONSTANTS = {
  REST_DENSITY: ${h.restDensity},
  GAS_CONSTANT: ${h.gasConstant},
  GAMMA: ${h.gamma},
  SMOOTHING_LENGTH: ${h.smoothingLengthM},
  GRAVITY: ${p.G},
  ATMOSPHERIC_PRESSURE: ${h.atmosphericPressurePa},
  /** Metres per scene unit on the Heron bench: jet heights, particle gravity, the liquid box. */
  METRES_PER_SCENE_UNIT: ${h.metresPerSceneUnit},
  /** Simulated seconds per displayed second for the jet and pool (docs/FLUIDS.md). */
  LIQUID_TIME_SCALE: ${h.liquidTimeScale},
} as const;

export const LED_SOLAR_CORE = {
  wallPlugEfficiency: ${ls.wallPlugEfficiency},
  siEfficiency: ${ls.siEfficiency},
  geometricEfficiency: ${ls.geometricEfficiency},
  chargeEfficiency: ${ls.chargeEfficiency},
  planckJ: ${ls.planckJ},
  speedOfLight: ${ls.speedOfLight},
} as const;

export const PARTICLE_LAYOUTS = {
  gpuBytes: ${pl.gpuParticleBytes},
  simBytes: ${pl.simParticleBytes},
  pipeBytes: ${pl.pipeParticleBytes},
  fieldLineBytes: ${pl.fieldLineParticleBytes},
  rollerExportStride: ${pl.rollerExportStride},
  gpuFloats: ${pl.gpuParticleFloats},
  simFloats: ${pl.simParticleFloats},
} as const;

export const WASM_SEG_DEFAULTS = {
  particleRadiiScene: [${w.particleRadiiScene.join(', ')}] as const,
  maxRollers: ${w.maxRollers},
  maxParticles: ${w.maxParticles},
} as const;

/** The SEG drive / drag law of both plants (src/physics/seg-roller-plant.ts). Assumed numbers; \`heft\` is derived. */
export const SEG_DRIVE = {
${Object.entries(segDriveValues(data)).map(([k, v]) => `  ${k}: ${v},`).join('\n')}
} as const;

/** How the rollers are held to their rings (assumed; ADR-0024). */
export const SEG_HOLD = {
${Object.entries(withoutComment(data.segHold)).map(([k, v]) => `  ${k}: ${v},`).join('\n')}
} as const;

/** Simulated nameplate watts — order-of-magnitude lab bus estimates, not metrology. */
export const VDG = {
  sphereRadiusM: ${vdg.sphereRadiusM},
  columnHeightM: ${vdg.columnHeightM},
  gapM: ${vdg.gapM},
  beltMaxMps: ${vdg.beltMaxMps},
  beltMaxCurrentA: ${vdg.beltMaxCurrentA},
  leakageROhm: ${vdg.leakageROhm},
  sparkDischargeFrac: ${vdg.sparkDischargeFrac},
  sparkDurS: ${vdg.sparkDurS},
  sparkRateWindowS: ${vdg.sparkRateWindowS},
} as const;

export const HALL = {
  stripLengthM: ${hall.stripLengthM},
  stripWidthM: ${hall.stripWidthM},
  iMaxA: ${hall.iMaxA},
  bMaxT: ${hall.bMaxT},
  smoothingTau: ${hall.smoothingTau},
} as const;

export const HALL_CARRIER_PROFILES = {
  semiconductor: { n: ${hs.n}, tM: ${hs.tM} },
  metal: { n: ${hm.n}, tM: ${hm.tM} },
} as const;

export const TRANSFORMER = {
  fHz: ${tf.fHz},
  np: ${tf.np},
  ns: ${tf.ns},
  lpH: ${tf.lpH},
  lsH: ${tf.lsH},
  kIdeal: ${tf.kIdeal},
  kLeakage: ${tf.kLeakage},
  rpOhm: ${tf.rpOhm},
  rsOhm: ${tf.rsOhm},
  rLoadOhm: ${tf.rLoadOhm},
  vPrimaryPeak: ${tf.vPrimaryPeak},
} as const;

/** Thermoelectric cooler, 1-D resolved leg — mirrored by PeltierState / PeltierConstants in C++. */
export const PELTIER = {
  seebeckVK: ${pel.seebeckVK},
  seebeckSlopeVK2: ${pel.seebeckSlopeVK2},
  seebeckRefK: ${pel.seebeckRefK},
  couples: ${pel.couples},
  rInternalOhm: ${pel.rInternalOhm},
  conductanceWK: ${pel.conductanceWK},
  legCells: ${pel.legCells},
  legHeatCapJK: ${pel.legHeatCapJK},
  plateHeatCapJK: ${pel.plateHeatCapJK},
  coldBlockHeatCapJK: ${pel.coldBlockHeatCapJK},
  sinkHeatCapJK: ${pel.sinkHeatCapJK},
  blockContactWK: ${pel.blockContactWK},
  sinkContactWK: ${pel.sinkContactWK},
  sinkWK: ${pel.sinkWK},
  coldLeakWK: ${pel.coldLeakWK},
  iMaxA: ${pel.iMaxA},
  loadMaxW: ${pel.loadMaxW},
  ambientK: ${pel.ambientK},
  deltaTRefK: ${pel.deltaTRefK},
  clampBelowAmbientK: ${pel.clampBelowAmbientK},
  clampAboveAmbientK: ${pel.clampAboveAmbientK},
} as const;

/** Hartmann MHD channel — mirrored by MHDState / MhdConstants in C++. */
export const MHD = {
  pumpAccelMs2: ${mhdc.pumpAccelMs2},
  flowUMaxMps: ${mhdc.flowUMaxMps},
  widthM: ${mhdc.widthM},
  halfGapM: ${mhdc.halfGapM},
  lengthM: ${mhdc.lengthM},
  sigmaSm: ${mhdc.sigmaSm},
  rhoKgM3: ${mhdc.rhoKgM3},
  nuM2s: ${mhdc.nuM2s},
  rLoadOhm: ${mhdc.rLoadOhm},
  bFieldBaseT: ${mhdc.bFieldBaseT},
  bFieldSpanT: ${mhdc.bFieldSpanT},
} as const;

/** Maglev gap spring–damper — mirrored by MaglevState / MaglevConstants in C++. */
export const MAGLEV = {
  kSpringNm: ${mag.kSpringNm},
  cDampNsm: ${mag.cDampNsm},
  massKg: ${mag.massKg},
  gapInitialM: ${mag.gapInitialM},
  gapTargetBaseM: ${mag.gapTargetBaseM},
  gapTargetSpanM: ${mag.gapTargetSpanM},
  gapMinM: ${mag.gapMinM},
  gapMaxM: ${mag.gapMaxM},
  liftDriveBase: ${mag.liftDriveBase},
  liftDriveSpan: ${mag.liftDriveSpan},
  rpmMax: ${mag.rpmMax},
  rpmErrBase: ${mag.rpmErrBase},
  rpmErrSpan: ${mag.rpmErrSpan},
} as const;

/** Faraday-disc generator — mirrored by HomopolarState / HomopolarConstants in C++. */
export const HOMOPOLAR = {
  discRadiusM: ${homo.discRadiusM},
  bAxialT: ${homo.bAxialT},
  rOhm: ${homo.rOhm},
  lHenry: ${homo.lHenry},
  inertiaKgM2: ${homo.inertiaKgM2},
  dragNmsPerRad: ${homo.dragNmsPerRad},
  tauDriveMaxNm: ${homo.tauDriveMaxNm},
  rpmMax: ${homo.rpmMax},
  tauDriveBase: ${homo.tauDriveBase},
  tauDriveSpan: ${homo.tauDriveSpan},
  tauDriveTanhGain: ${homo.tauDriveTanhGain},
} as const;

/** Rail sled — mirrored by LorentzState / LorentzSledConstants in C++. */
export const LORENTZ_SLED = {
  railLengthM: ${lz.railLengthM},
  railGapM: ${lz.railGapM},
  sledMassKg: ${lz.sledMassKg},
  supplyVMax: ${lz.supplyVMax},
  circuitROhm: ${lz.circuitROhm},
  circuitLH: ${lz.circuitLH},
  frictionMu: ${lz.frictionMu},
  viscousDampingNsm: ${lz.viscousDampingNsm},
  vEpsMps: ${lz.vEpsMps},
  fieldTDefault: ${lz.fieldTDefault},
  fieldTMax: ${lz.fieldTMax},
  vMaxMps: ${lz.vMaxMps},
  iMaxA: ${lz.iMaxA},
} as const;

/**
 * Thomson jumping ring — mirrored by ThomsonState / JumpingRingConstants in
 * C++. No fHz here on purpose: the plant drives the primary at the lab mains
 * frequency TRANSFORMER.fHz, so the two benches share one number.
 */
export const JUMPING_RING = {
  primaryLH: ${jr.primaryLH},
  primaryROhm: ${jr.primaryROhm},
  primaryVPeak: ${jr.primaryVPeak},
  ringLH: ${jr.ringLH},
  ringROhm: ${jr.ringROhm},
  ringMassKg: ${jr.ringMassKg},
  couplingK0: ${jr.couplingK0},
  couplingLambdaM: ${jr.couplingLambdaM},
  dragNsm: ${jr.dragNsm},
  poleHeightM: ${jr.poleHeightM},
  heightRefM: ${jr.heightRefM},
  iPrimaryMaxA: ${jr.iPrimaryMaxA},
  iRingMaxA: ${jr.iRingMaxA},
} as const;

/** Pulse coil — JS-only plant (no wasmMode), so TS is the only target. */
export const PULSE_COIL_CORE = {
  rOhm: ${pc.rOhm},
  lHenry: ${pc.lHenry},
  capF: ${pc.capF},
  turns: ${pc.turns},
  coilRadiusM: ${pc.coilRadiusM},
  armatureMassKg: ${pc.armatureMassKg},
  armatureTravelMaxM: ${pc.armatureTravelMaxM},
  vChargeMax: ${pc.vChargeMax},
  kAttractNA2: ${pc.kAttractNA2},
  cDampNsm: ${pc.cDampNsm},
  chargeTauS: ${pc.chargeTauS},
  fireFraction: ${pc.fireFraction},
} as const;

/**
 * Lab charge bus (ADR-0013) — TS only: the bus writes the Kelvin seed from JS
 * before the step, and the C++ plant only clamps what it is handed.
 */
export const CHARGE_COUPLING = {
  vdgToKelvinSeparationM: ${data.chargeCoupling.vdgToKelvinSeparationM},
} as const;

/** Halbach viewer — JS-only plant (no wasmMode), so TS is the only target. */
export const HALBACH_VIZ = {
  radiusM: ${hv.radiusM},
  thicknessM: ${hv.thicknessM},
  segmentMin: ${hv.segmentMin},
  segmentMax: ${hv.segmentMax},
  segmentSpan: ${hv.segmentSpan},
  magAngleBase: ${hv.magAngleBase},
  magAngleSpan: ${hv.magAngleSpan},
} as const;

/**
 * Lenz drop tube — JS-only plant (wasmMode null), so TS is the only target.
 * Conductivities are in MS/m (the setpoint slider's unit); the plant scales by
 * 1e6. No nameplate: the bench's only source is gravity, so there is no pipe.
 */
export const DROP_TUBE = {
  magnetBrT: ${dt.magnetBrT},
  magnetRadiusM: ${dt.magnetRadiusM},
  magnetLengthM: ${dt.magnetLengthM},
  magnetDensityKgM3: ${dt.magnetDensityKgM3},
  tubeMeanRadiusM: ${dt.tubeMeanRadiusM},
  tubeWallM: ${dt.tubeWallM},
  tubeLengthM: ${dt.tubeLengthM},
  tubeSigmaMSm: ${dt.tubeSigmaMSm},
  sigmaMaxMSm: ${dt.sigmaMaxMSm},
  releaseMinM: ${dt.releaseMinM},
  releaseMaxM: ${dt.releaseMaxM},
  catchBelowM: ${dt.catchBelowM},
  holdS: ${dt.holdS},
  dwellS: ${dt.dwellS},
  iEddyMaxA: ${dt.iEddyMaxA},
  vRefMps: ${dt.vRefMps},
} as const;

export const ENERGY_NETWORK_NAMEPLATES = {
  simulatedOrderOfMagnitude: ${en.simulatedOrderOfMagnitude},
  deviceNameplateWatts: {
    seg: ${np.seg},
    heron: ${np.heron},
    kelvin: ${np.kelvin},
    solar: ${np.solar},
    peltier: ${np.peltier},
    mhd: ${np.mhd},
    maglev: ${np.maglev},
    homopolar: ${np.homopolar},
    transformer: ${np.transformer},
    'halbach-viz': ${np['halbach-viz']},
    vdg: ${np.vdg},
    hall: ${np.hall},
    'lorentz-sled': ${np['lorentz-sled']},
    'jumping-ring': ${np['jumping-ring']},
    'pulse-coil': ${np['pulse-coil']},
  },
} as const;

export const SCENE_SCALING = ${JSON.stringify(scene, null, 2)} as const;

/** Runtime guard — call once during bootstrap if desired. */
export function assertParticleLayouts(): void {
  if (PARTICLE_LAYOUTS.gpuBytes !== PARTICLE_LAYOUTS.gpuFloats * 4) {
    throw new Error('GpuParticle byte stride mismatch');
  }
  if (PARTICLE_LAYOUTS.simBytes !== PARTICLE_LAYOUTS.simFloats * 4) {
    throw new Error('SimParticle byte stride mismatch');
  }
}

export const SILICON_REFRACTIVE_INDEX = MATERIALS.siliconRefractiveIndex;
`;
}

/**
 * Resolve physics/coupling.json against the nameplates. An edge states either
 * `maxWatts` or `nameplate` (a device id); a nameplate that does not exist is a
 * hard error, so a pipe is dropped rather than drawn with an invented watt.
 */
function resolveEnergyPipes(coupling, data) {
  const nameplates = data.energyNetwork.deviceNameplateWatts;
  const seen = new Set();
  return coupling.energyPipes.map((e, i) => {
    const where = `physics/coupling.json energyPipes[${i}] (${e.from} → ${e.to})`;
    if (typeof e.from !== 'string' || typeof e.to !== 'string') throw new Error(`${where}: from/to must be device ids`);
    const key = `${e.from}-${e.to}`;
    if (seen.has(key)) throw new Error(`${where}: duplicate edge`);
    seen.add(key);
    const hasLiteral = typeof e.maxWatts === 'number';
    const hasNameplate = typeof e.nameplate === 'string';
    if (hasLiteral === hasNameplate) throw new Error(`${where}: set exactly one of maxWatts / nameplate`);
    let maxWatts = e.maxWatts;
    if (hasNameplate) {
      maxWatts = nameplates[e.nameplate];
      if (typeof maxWatts !== 'number') {
        throw new Error(`${where}: no energyNetwork.deviceNameplateWatts['${e.nameplate}'] — skip the pipe, do not invent a watt`);
      }
    }
    if (!(maxWatts > 0)) throw new Error(`${where}: maxWatts must be > 0`);
    if (!Array.isArray(e.color) || e.color.length !== 3) throw new Error(`${where}: color must be [r, g, b]`);
    return {
      from: e.from,
      to: e.to,
      maxWatts,
      speed: e.speed ?? 1.5,
      color: e.color,
      nameplate: hasNameplate ? e.nameplate : null
    };
  });
}

function emitCouplingTs(pipes) {
  const rows = pipes.map((p) =>
    `  { from: '${p.from}', to: '${p.to}', maxWatts: ${p.maxWatts}, speed: ${p.speed}, `
    + `color: [${p.color.join(', ')}], nameplate: ${p.nameplate ? `'${p.nameplate}'` : 'null'} },`
  ).join('\n');
  return `/**
 * AUTO-GENERATED from physics/coupling.json — do not edit.
 * Regenerate: npm run codegen:constants
 */

export interface EnergyPipeCatalogRow {
  readonly from: string;
  readonly to: string;
  /** Pipe capacity (W) — simulated order-of-magnitude, not metrology. */
  readonly maxWatts: number;
  readonly speed: number;
  readonly color: readonly [number, number, number];
  /** Device whose nameplate set maxWatts, or null for a literal capacity. */
  readonly nameplate: string | null;
}

export const ENERGY_PIPE_CATALOG: readonly EnergyPipeCatalogRow[] = [
${rows}
];
`;
}

function emitCouplingH(pipes) {
  const rows = pipes.map((p) => `    { "${p.from}", "${p.to}", ${f32(p.maxWatts)} },`).join('\n');
  return `// AUTO-GENERATED from physics/coupling.json — do not edit.
// Regenerate: npm run codegen:constants
#pragma once

namespace power_gen {

/** One lab energy pipe by device id; the consumer maps ids to SimModes. */
struct EnergyPipeCatalogRow {
    const char* from;
    const char* to;
    float maxWatts;
};

static constexpr EnergyPipeCatalogRow ENERGY_PIPE_CATALOG[] = {
${rows}
};

static constexpr int ENERGY_PIPE_CATALOG_COUNT = ${pipes.length};

} // namespace power_gen
`;
}

function emitJs(tsBody) {
  return tsBody
    .replace(/ as const/g, '')
    .replace(/: void/g, '')
    .replace(/export function assertParticleLayouts\(\)/g, 'export function assertParticleLayouts()');
}

function sha256(text) {
  return createHash('sha256').update(text).digest('hex');
}

function writeOrCheck(path, content) {
  if (CHECK) {
    let existing;
    try {
      existing = readFileSync(path, 'utf8');
    } catch {
      console.error(`[codegen] missing ${path} — run npm run codegen:constants`);
      process.exit(1);
    }
    if (existing !== content) {
      console.error(`[codegen] stale: ${path}`);
      process.exit(1);
    }
    return;
  }
  writeFileSync(path, content);
}

/**
 * Hard physical anchors. μ0 was once committed a decade low (…e-7 instead of
 * …e-6): every dipole field and energy density derived from it was off by 10×,
 * and nothing failed because everything agreed with the typo. These checks tie
 * the source of truth to a value the repo can verify from first principles.
 */
function validatePhysicalAnchors(data) {
  const errors = [];
  const p = data.physical;
  const mu0Ref = 4 * Math.PI * 1e-7; // exact before the 2019 SI redefinition; within 1e-9 after
  if (Math.abs(p.MU_0 - mu0Ref) / mu0Ref > 1e-6) {
    errors.push(`physical.MU_0 = ${p.MU_0}; expected 4π×10⁻⁷ = ${mu0Ref} H/m (relative error > 1e-6)`);
  }
  const eps0Ref = 1 / (mu0Ref * p.C * p.C);
  if (Math.abs(p.EPSILON_0 - eps0Ref) / eps0Ref > 1e-6) {
    errors.push(`physical.EPSILON_0 = ${p.EPSILON_0}; 1/(μ0 c²) = ${eps0Ref} F/m — μ0, ε0 and c disagree`);
  }
  const m = data.segMagnet;
  const magRef = m.Br / (mu0Ref * m.mu_r);
  if (Math.abs(m.magnetizationAm - magRef) / magRef > 1e-3) {
    errors.push(`segMagnet.magnetizationAm = ${m.magnetizationAm}; Br/(μ0 μr) = ${magRef.toFixed(0)} A/m`);
  }
  // Drop tube: the drag formula is the thin-wall limit, and the setpoint slider
  // must be able to reach the catalog tube's own conductivity.
  const dt = data.dropTube;
  if (!(dt.tubeWallM < 0.25 * dt.tubeMeanRadiusM)) {
    errors.push(`dropTube.tubeWallM = ${dt.tubeWallM} is not thin against tubeMeanRadiusM = ${dt.tubeMeanRadiusM}; the 45/1024 drag law needs w ≪ a`);
  }
  if (!(dt.magnetRadiusM < dt.tubeMeanRadiusM - dt.tubeWallM / 2)) {
    errors.push(`dropTube magnet (r = ${dt.magnetRadiusM} m) does not fit the bore (inner radius ${dt.tubeMeanRadiusM - dt.tubeWallM / 2} m)`);
  }
  if (!(dt.tubeSigmaMSm > 0 && dt.tubeSigmaMSm <= dt.sigmaMaxMSm)) {
    errors.push(`dropTube.tubeSigmaMSm = ${dt.tubeSigmaMSm} must be in (0, sigmaMaxMSm = ${dt.sigmaMaxMSm}]`);
  }
  if (!(dt.releaseMinM > 0 && dt.releaseMinM < dt.releaseMaxM)) {
    errors.push(`dropTube release range ${dt.releaseMinM}..${dt.releaseMaxM} m is empty`);
  }
  errors.push(...validateSegLayers(data));
  return errors;
}

function main() {
  const data = loadJson();
  const anchorErrors = validatePhysicalAnchors(data);
  if (anchorErrors.length) {
    for (const e of anchorErrors) console.error(`[codegen] ${e}`);
    process.exit(1);
  }
  mkdirSync(OUT_DIR, { recursive: true });
  mkdirSync(dirname(SHADER_OUT), { recursive: true });

  const h = emitH(data);
  const wgsl = emitWgsl(data);
  const ts = emitTs(data);
  const js = emitJs(ts);

  const pipes = resolveEnergyPipes(JSON.parse(readFileSync(COUPLING_JSON, 'utf8')), data);

  const outputs = [
    [join(OUT_DIR, 'lab-coupling.ts'), emitCouplingTs(pipes)],
    [join(OUT_DIR, 'lab-coupling.h'), emitCouplingH(pipes)],
    [join(OUT_DIR, 'constants.h'), h],
    [join(OUT_DIR, 'constants.wgsl'), wgsl],
    [join(OUT_DIR, 'physics-constants.ts'), ts],
    [join(OUT_DIR, 'physics-constants.js'), js],
    [SHADER_OUT, wgsl],
    [join(OUT_DIR, 'seg-layers.ts'), emitSegLayersTs(data)],
    [join(OUT_DIR, 'seg-layer-sources.ts'), emitSegLayerSourcesTs(data)],
    [join(dirname(SHADER_OUT), 'seg-layers.wgsl'), emitSegLayersWgsl(data)],
  ];

  for (const [path, content] of outputs) {
    writeOrCheck(path, content);
  }

  if (CHECK) {
    console.log(`[codegen] OK — ${outputs.length} files match physics/constants.json + physics/coupling.json`);
  } else {
  const hash = sha256(readFileSync(SRC_JSON, 'utf8'));
    console.log(`[codegen] wrote ${outputs.length} files (source sha256 ${hash.slice(0, 12)}…)`);
  }
}

main();
