/**
 * Shared SEG operator / plant state — drive setpoint, excitation, physics step.
 * Live dashboard numbers flow through TelemetryHub (publishFrame → subscribers).
 * Used by the operator panel and both WebGPU / WebGL2 render paths.
 */

import { createDevicePhysicsState, stepDevicePhysics } from './renderers/shared/device-physics';
import type { DevicePhysicsState } from './renderers/shared/device-physics';
import { SEG_DRIVE } from '../generated/physics-constants';
import { copySegState, seatSegRollers, type SegPlantState } from './physics/seg-roller-plant';
import { ValidatedConstants } from './ValidatedConstants';
import { SEG_DATA } from './scientific-data';
import type { SegOperatorTelemetry } from './telemetry/types';

/**
 * Literature reference values aligned with ValidatedConstants / scientific-data.
 * Prefer these (or TelemetryHub meta) over hardcoding in UI code.
 */
export const SEG_SPEC = {
  B_SURFACE_T: SEG_DATA?.B_FIELD?.surface
    ?? ValidatedConstants.SEG_PHYSICS.B_FIELD_SURFACE?.value
    ?? 0.7048,
  ENERGY_DENSITY_SURFACE_JM3: SEG_DATA?.ENERGY_DENSITY?.surface
    ?? ValidatedConstants.SEG_PHYSICS.ENERGY_DENSITY_SURFACE?.value
    ?? 1.976e6,
  CLAIMED_INNER_RPM: 2850,
  CLAIMED_OUTPUT_KW: 15,
  NdFeB_REMANENCE_T: SEG_DATA?.MAGNET?.Br
    ?? ValidatedConstants.SEG_MAGNET?.Br
    ?? 1.48,
  ROLLER_COUNT_SEARL: '10 / 25 / 35',
  B_SURFACE_UNCERTAINTY: ValidatedConstants.SEG_PHYSICS.B_FIELD_SURFACE?.uncertainty ?? 0.05,
  B_SURFACE_VALIDATED: ValidatedConstants.SEG_PHYSICS.B_FIELD_SURFACE?.isValidated ?? true,
} as const;

const STATUS = {
  STANDBY: 'standby',
  SPINUP: 'spinup',
  OPERATIONAL: 'operational',
  STOPPING: 'stopping',
  ESTOP: 'estop',
} as const;

export type OperatorStatus = (typeof STATUS)[keyof typeof STATUS];

/** Steps the SEG plant state in place over `dt` seconds at `drive` 0..1. */
export type SegPlantStepper = (physics: DevicePhysicsState, dt: number, drive: number) => void;

export class SEGOperatorState {
  status: OperatorStatus = STATUS.STANDBY;
  isRunning = false;
  /** When true, {@link step} is a no-op — telemetry is injected by the replay player. */
  replayMode = false;
  /** Drive setpoint 0–1 (operator throttle, not sim time dilation) */
  targetDrive = 0.5;
  magneticFieldStrength = 0.5;
  loadResistance = 100;
  /** Ring poles: +1 alternating, −1 every ring the same way up. */
  segPolarity = 1;
  /** The layout preset whose rollers the plant turns (row of SEG_FORCE_LAYOUTS). */
  private _layoutIndex = 0;
  totalEnergy = 0;
  private _efficiency = 0;
  physics: DevicePhysicsState;
  private _displayRpm = 0;
  private _displayField = 0;
  /**
   * Bumped by every operator action that rewrites plant state or status
   * (start / stop / E-stop / reset / replay). The plant worker tags each step
   * batch with it and drops a result computed before the action, so an
   * in-flight step can never undo a button press. Knobs (`targetDrive`, field,
   * load) are plain inputs and do not bump it.
   */
  epoch = 0;

  constructor() {
    this.physics = createDevicePhysicsState('seg');
    this.physics.magneticFieldStrength = this.magneticFieldStrength;
  }

  start(): void {
    this.epoch++;
    if (this.status === STATUS.ESTOP) return;
    this.isRunning = true;
    this.status = STATUS.SPINUP;
  }

  stop(): void {
    this.epoch++;
    if (this.status === STATUS.ESTOP) return;
    this.isRunning = false;
    this.status = STATUS.STOPPING;
  }

  estop(): void {
    this.epoch++;
    this.isRunning = false;
    this.status = STATUS.ESTOP;
    this.physics.segOmega = 0;
    this.physics.segSpin.fill(0);
    this.physics.corona = 0;
  }

  get segLayoutIndex(): number { return this._layoutIndex; }
  /** Another preset is another machine: its rollers start where the present speed has them. */
  set segLayoutIndex(index: number) {
    if (index === this._layoutIndex && index === this.physics.segLayoutIndex) return;
    this.epoch++; // a worker batch in flight still steps the old machine
    this._layoutIndex = index;
    seatSegRollers(this.physics, index);
  }

  reset(): void {
    this.epoch++;
    this.isRunning = false;
    this.status = STATUS.STANDBY;
    this.totalEnergy = 0;
    this._efficiency = 0;
    // The rollers stop where they stand: a reset clears the plant, not the roller phase.
    const { segPhase, segSlipPhase } = this.physics;
    this.physics = Object.assign(createDevicePhysicsState('seg'), {
      segPhase, segSlipPhase, segLayoutIndex: this._layoutIndex, segPolarity: this.segPolarity
    });
    this.physics.magneticFieldStrength = this.magneticFieldStrength;
    this._displayRpm = 0;
    this._displayField = 0;
  }

  clearEstop(): void {
    if (this.status === STATUS.ESTOP) {
      this.epoch++;
      this.status = STATUS.STANDBY;
    }
  }

  getDrive(): number {
    if (this.status === STATUS.ESTOP || !this.isRunning) return 0;
    return this.targetDrive;
  }

  enterReplayMode(): void {
    this.epoch++;
    this.replayMode = true;
  }

  exitReplayMode(): void {
    this.epoch++;
    this.replayMode = false;
  }

  /**
   * Drive plant display fields from a recorded telemetry row.
   * Does not integrate physics.
   */
  applyReplaySample(sample: {
    seg_omega?: number | string;
    corona?: number | string;
    drive?: number | string;
    excitation_pct?: number | string;
    load_ohm?: number | string;
    status?: number | string;
    rpm_inner?: number | string;
    field_sim_t?: number | string;
    efficiency_pct?: number | string;
  }): void {
    this.epoch++;
    const omega = Number(sample.seg_omega);
    const corona = Number(sample.corona);
    const drive = Number(sample.drive);
    const exc = Number(sample.excitation_pct);
    const load = Number(sample.load_ohm);
    if (Number.isFinite(omega)) this.physics.segOmega = omega;
    if (Number.isFinite(corona)) this.physics.corona = corona;
    if (Number.isFinite(drive)) this.targetDrive = Math.max(0, Math.min(1, drive));
    if (Number.isFinite(exc)) {
      this.magneticFieldStrength = Math.max(0, Math.min(1, exc / 100));
      this.physics.magneticFieldStrength = this.magneticFieldStrength;
    }
    if (Number.isFinite(load) && load > 0) this.loadResistance = load;
    const st = String(sample.status || '');
    if (st === STATUS.STANDBY || st === STATUS.SPINUP || st === STATUS.OPERATIONAL
      || st === STATUS.STOPPING || st === STATUS.ESTOP) {
      this.status = st;
      this.isRunning = st === STATUS.SPINUP || st === STATUS.OPERATIONAL;
    }
    const rpm = Number(sample.rpm_inner);
    if (Number.isFinite(rpm)) this._displayRpm = rpm;
    const field = Number(sample.field_sim_t);
    if (Number.isFinite(field)) this._displayField = field;
    const eff = Number(sample.efficiency_pct);
    if (Number.isFinite(eff)) this._efficiency = eff;
  }

  /**
   * Copy the plant into a bench's device state. The operator holds the only SEG
   * plant: a bench shows it and never steps one of its own.
   */
  mirrorTo(state: SegPlantState): void {
    copySegState(this.physics, state);
  }

  /**
   * One plant step and the status that follows from it. `stepPlant` is the
   * plant that owns the rotor: the TypeScript one, or the C++ one through
   * `segWasm.stepSeg` — never both.
   */
  step(dt: number, stepPlant: SegPlantStepper = stepDevicePhysics): void {
    if (this.replayMode) return;
    if (dt <= 0) return;

    this.physics.magneticFieldStrength = this.magneticFieldStrength;
    this.physics.segLoadOhm = this.loadResistance;
    this.physics.segPolarity = this.segPolarity;
    stepPlant(this.physics, dt, this.getDrive());

    const w = this.physics.segOmega;

    if (this.status === STATUS.ESTOP) {
      // locked out
    } else if (this.isRunning) {
      if (w > 0.85 && this.status !== STATUS.OPERATIONAL) {
        this.status = STATUS.OPERATIONAL;
      } else if (w <= 0.85 && this.status !== STATUS.OPERATIONAL) {
        this.status = STATUS.SPINUP;
      }
    } else if (this.status === STATUS.STOPPING && w < 0.02) {
      this.status = STATUS.STANDBY;
    }
  }

  /** Normalised rotation 0–120 used by legacy telemetry formulas */
  get rotationSpeed(): number {
    return Math.min(SEG_DRIVE.gaugeSpeedMax, this.physics.segOmega * 100);
  }

  /** Inner ring RPM derived from integrated angular velocity */
  get innerRpm(): number {
    return Math.round(this.rotationSpeed * (SEG_DRIVE.omegaRefRpm / 100));
  }

  /** Terminal RPM scale (inner ring at segOmega = 1) */
  get terminalInnerRpm(): number {
    return SEG_DRIVE.omegaRefRpm;
  }

  computeTelemetry(deltaTime = 0.016): SegOperatorTelemetry {
    const rotationSpeed = this.rotationSpeed;
    const segOmega = this.physics.segOmega;
    const corona = this.physics.corona;

    const voltage = rotationSpeed * this.magneticFieldStrength * SEG_DRIVE.gaugeVoltsPerSpeed;
    const current = this.loadResistance > 0 ? voltage / this.loadResistance : 0;
    const power = voltage * current;

    const fieldSim = this.magneticFieldStrength * (1 + rotationSpeed / 200) * SEG_SPEC.B_SURFACE_T;
    const fieldClaimedRef = SEG_SPEC.B_SURFACE_T * this.magneticFieldStrength;

    const tempBase = 25;
    const temp = tempBase + rotationSpeed * 0.3 + corona * 12;

    if (this.isRunning && rotationSpeed > 0) {
      const target = 85 + (rotationSpeed / 100) * 10;
      this._efficiency += (target - this._efficiency) * deltaTime * 2;
      this._efficiency = Math.max(80, Math.min(95, this._efficiency));
    } else if (deltaTime > 0) {
      // Per published frame, but not while time is stopped (paused, dt 0).
      this._efficiency = rotationSpeed > 0.5 ? this._efficiency * 0.98 : 0;
    }

    if (this.isRunning && rotationSpeed > 0 && deltaTime > 0) {
      this.totalEnergy += power * deltaTime / 3600000;
    }

    const smooth = 1 - Math.exp(-deltaTime * 8);
    this._displayRpm += (this.innerRpm - this._displayRpm) * smooth;
    this._displayField += (fieldSim - this._displayField) * smooth;

    return {
      status: this.status,
      segOmega,
      corona,
      rpmInner: this.innerRpm,
      rpmDisplay: Math.round(this._displayRpm),
      rpmPct: Math.min(100, (segOmega / 1.0) * 100),
      voltage,
      current,
      power,
      fieldSim,
      fieldClaimedRef,
      temperature: temp,
      efficiency: this._efficiency,
      totalEnergy: this.totalEnergy,
      drive: this.getDrive(),
      excitationPct: Math.round(this.magneticFieldStrength * 100),
    };
  }
}

/** Singleton used across the dashboard */
export const segOperator = new SEGOperatorState();
export { STATUS as OPERATOR_STATUS };

if (typeof window !== 'undefined') {
  window.segOperator = segOperator;
}
