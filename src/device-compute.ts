/**
 * DeviceComputeManager - Manages compute pipeline setup and execution for device instances
 * Handles: compute pipeline, compute bind groups, compute uniforms
 */
import { writeQueueBuffer } from './gpu-buffer-write';
import type { DeviceInstanceConfig } from './device-instance';
import type { DevicePipelineManager } from './device-pipeline-manager';
import type { DevicePhysicsState } from './renderers/shared/device-physics';
import { getParticleUniforms } from './devices/device-registry';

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

    const [p0, p1, p2, p3] = getParticleUniforms(physicsState, {
      time,
      drive: this.pipelineManager.visualizer?.plantDrive ?? 0
    });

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
