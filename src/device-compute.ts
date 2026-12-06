/**
 * DeviceComputeManager - Manages compute pipeline setup and execution for device instances
 * Handles: compute pipeline, compute bind groups, compute uniforms
 */
import { writeQueueBuffer } from './gpu-buffer-write';
import type { DeviceInstanceConfig } from './device-instance';
import type { DevicePipelineManager } from './device-pipeline-manager';
import type { DevicePhysicsState } from './renderers/shared/device-physics';
import { VDG_V_BREAK } from './devices/quanta/van-de-graaff';
import { HALL } from './devices/quanta/hall-effect';
import { RING } from './devices/quanta/jumping-ring';
import { dropTubeParticleUniforms } from './devices/quanta/drop-tube';
import { homeSolarParticleUniforms } from './devices/quanta/home-solar';
import { scooterParticleUniforms } from './devices/quanta/e-scooter-paths';
import { advanceMhdTravel } from './devices/core/mhd-parcels';
import { KELVIN_CONSTANTS } from '../generated/physics-constants';
import { advancePeltierAir } from './devices/core/peltier-mesh';

interface ComputeGeometryHost {
  particles: GPUBuffer;
}

class DeviceComputeManager {
  device: GPUDevice;
  id: string;
  config: DeviceInstanceConfig;
  pipelineManager: DevicePipelineManager;
  geometry: ComputeGeometryHost;

  computePipeline: GPUComputePipeline | GPURenderPipeline | null = null;
  computeBindGroup: GPUBindGroup | null = null;
  computeUniformBuffer: GPUBuffer | null = null;
  /** Per-frame ComputeUniforms staging (48 B), reused — writeBuffer copies. */
  private readonly _computeUniformData = new Float32Array(12);
  scaledParticleCount = 0;
  speedMult = 1.0;

  constructor(device: GPUDevice, id: string, config: DeviceInstanceConfig, pipelineManager: DevicePipelineManager, geometry: ComputeGeometryHost) {
    this.device = device;
    this.id = id;
    this.config = config;
    this.pipelineManager = pipelineManager;
    this.geometry = geometry;
  }

  async setupComputeResources(): Promise<void> {
    this.computePipeline = this.pipelineManager.computePipeline;
    if (!this.computePipeline) return;

    // Compute uniform buffer: time, mode, particleCount, speedMult,
    // physics×4, lodLevel + 3 pad (48 bytes) — see common/compute-uniforms.wgsl
    this.computeUniformBuffer = this.device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST
    });

    // Track buffer for profiling if visualizer is available (optional)
    if (this.pipelineManager.visualizer && this.pipelineManager.visualizer.profiler) {
      this.pipelineManager.visualizer.profiler.trackBuffer?.(`device-${this.id}-compute-uniforms`, 48, GPUBufferUsage.UNIFORM);
    }

    // Compute bind group: binding 0 = particles storage, binding 1 = uniforms
    // Layout: docs/BINDINGS.md → particleCompute
    const cache = this.pipelineManager.visualizer?.pipelineCache;
    this.computeBindGroup = cache
      ? cache.createBindGroup('particleCompute', [
          { binding: 0, resource: { buffer: this.geometry.particles } },
          { binding: 1, resource: { buffer: this.computeUniformBuffer } }
        ], `device-${this.id}-compute-bg`)
      : this.device.createBindGroup({
          layout: (this.computePipeline as GPUComputePipeline).getBindGroupLayout(0),
          entries: [
            { binding: 0, resource: { buffer: this.geometry.particles } },
            { binding: 1, resource: { buffer: this.computeUniformBuffer } }
          ]
        });
  }

  /**
   * @param particleCount count *before* GPU LOD — the shader applies
   *   `lodLevel` itself (common/overview-lod.wgsl).
   * @param lodLevel overview particle LOD 0..3
   */
  updateComputeUniforms(time: number, mode: number, particleCount: number, speedMult = 1.0, physicsState: DevicePhysicsState | null = null, lodLevel = 0): void {
    if (!this.computeUniformBuffer) return;

    this.scaledParticleCount = particleCount >>> Math.max(0, Math.min(3, lodLevel | 0));
    this.speedMult = speedMult;

    let p0 = 0, p1 = 0, p2 = 0, p3 = 0;
    if (physicsState) {
      if (physicsState.deviceId === 'heron') {
        p0 = physicsState.heronHead / Math.max(0.01, physicsState.heronHeadMax);
        p1 = physicsState.heronVExit / 8;
      } else if (physicsState.deviceId === 'kelvin') {
        // posKelvin: the stand-in train reads the jet speed at the tips (m/s).
        p0 = physicsState.kelvinVoltageN;
        p1 = physicsState.kelvinSparkTimer > 0 ? 1 : 0;
        p2 = KELVIN_CONSTANTS.JET_SPEED_MAX_MS * Math.min(1, Math.max(0, this.pipelineManager.visualizer?.plantDrive ?? 0));
      } else if (physicsState.deviceId === 'solar') {
        p0 = physicsState.batteryCharge;
      } else if (physicsState.deviceId === 'peltier') {
        // posPeltier: air-parcel drift beside the sink and beside the block.
        [p0, p1] = advancePeltierAir(physicsState, time);
      } else if (physicsState.deviceId === 'mhd') {
        // posMhd: centre-line transits (fractional) and the raw Hartmann
        // number — the profile is evaluated in the shader, not normalised here.
        p0 = advanceMhdTravel(physicsState, time);
        p1 = Math.min(1, (physicsState.mhdBFieldT ?? 0) / 1.0);
        p2 = Math.max(0, physicsState.mhdHartmann ?? 0);
      } else if (physicsState.deviceId === 'transformer') {
        p0 = Math.min(1, Math.abs(physicsState.transformerIpA ?? 0) / 4);
        p1 = Math.min(1, Math.abs(physicsState.transformerIsA ?? 0) / 3);
        p2 = physicsState.transformerFluxN ?? 0;
        p3 = physicsState.transformerK ?? 0.95;
      } else if (physicsState.deviceId === 'maglev') {
        p0 = physicsState.maglevGap ?? 0.018;
        p1 = physicsState.maglevFieldT ?? 0.5;
      } else if (physicsState.deviceId === 'homopolar') {
        p0 = (physicsState.homopolarRpm ?? 0) / 3600;
        p1 = Math.min(1, (physicsState.homopolarEmfV ?? 0) / 2);
        p2 = physicsState.homopolarAngle ?? 0;
      } else if (physicsState.deviceId === 'halbach-viz') {
        p0 = (physicsState.halbachSegmentCount ?? 8) / 24;
        p1 = Math.min(1, (physicsState.halbachPeakBT ?? 0) / 0.8);
      } else if (physicsState.deviceId === 'pulse-coil') {
        p0 = Math.min(1, Math.abs(physicsState.pulseCoilCurrentA ?? 0) / 80);
        p1 = Math.min(1, (physicsState.pulseCoilBPeakT ?? 0) / 1.5);
        p2 = Math.min(1, (physicsState.pulseCoilArmatureM ?? 0) / 0.12);
      } else if (physicsState.deviceId === 'vdg') {
        p0 = Math.min(1, (physicsState.vdgVoltage ?? 0) / VDG_V_BREAK);
        p1 = (physicsState.vdgSparkHz ?? 0) > 0 ? 1 : 0;
      } else if (physicsState.deviceId === 'hall') {
        p0 = Math.min(1, (physicsState.hallCurrent ?? 0) / HALL.iMaxA);
        p1 = Math.min(1, (physicsState.hallFieldT ?? 0) / HALL.bMaxT);
      } else if (physicsState.deviceId === 'lorentz-sled') {
        // 22 / 2 / 1.2 mirror LORENTZ.iMaxA / railLengthM / fieldTMax in
        // devices/quanta/lorentz-sled.ts.
        p0 = Math.min(1, Math.abs(physicsState.lorentzCurrentA ?? 0) / 22);
        p1 = ((((physicsState.lorentzPositionM ?? 0) % 2) + 2) % 2) / 2;
        p2 = Math.min(1, (physicsState.lorentzFieldT ?? 0) / 1.2);
      } else if (physicsState.deviceId === 'jumping-ring') {
        p0 = Math.min(1, Math.abs(physicsState.ringCurrentA ?? 0) / RING.iRingMaxA);
        p1 = Math.min(1, (physicsState.ringHeightM ?? 0) / RING.poleHeightM);
        p2 = Math.min(1, (physicsState.ringCouplingK ?? 0) / RING.couplingK0);
      } else if (physicsState.deviceId === 'drop-tube') {
        [p0, p1, p2, p3] = dropTubeParticleUniforms(physicsState);
      } else if (physicsState.deviceId === 'home-solar') {
        [p0, p1, p2, p3] = homeSolarParticleUniforms(physicsState);
      } else if (physicsState.deviceId === 'e-scooter') {
        [p0, p1, p2, p3] = scooterParticleUniforms(physicsState);
      }
    }

    const u = this._computeUniformData;
    u[0] = time; u[1] = mode; u[2] = particleCount; u[3] = speedMult;
    u[4] = p0; u[5] = p1; u[6] = p2; u[7] = p3;
    u[8] = Math.max(0, Math.min(3, lodLevel | 0)); u[9] = 0; u[10] = 0; u[11] = 0;
    writeQueueBuffer(this.device, this.computeUniformBuffer, u);
  }

  /**
   * Dispatch compute shader with given dispatch dimensions
   * @param computePass - The compute pass encoder
   * @param workgroupCountX - Number of workgroups in X dimension
   * @param workgroupCountY - Number of workgroups in Y dimension (default: 1)
   * @param workgroupCountZ - Number of workgroups in Z dimension (default: 1)
   */
  dispatchCompute(computePass: GPUComputePassEncoder, workgroupCountX: number, workgroupCountY = 1, workgroupCountZ = 1): void {
    if (!this.computePipeline || !this.computeBindGroup) return;

    computePass.setPipeline(this.computePipeline as GPUComputePipeline);
    computePass.setBindGroup(0, this.computeBindGroup);
    computePass.dispatchWorkgroups(workgroupCountX, workgroupCountY, workgroupCountZ);
  }
}

export { DeviceComputeManager };
