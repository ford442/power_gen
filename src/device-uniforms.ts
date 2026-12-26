/**
 * DeviceUniformManager - Manages uniform buffer setup and updates for device instances
 * Handles: material uniforms, core material buffers, coil material buffers.
 *
 * DeviceUniforms (pose / renderMode / energy) are not a per-device buffer any
 * more: they live in the visualizer's uniform ring, one slot per part
 * (devices/device-render.ts `_deviceUniformOffset`, #225 §3).
 */
import { getDeviceModeIndex, getDevicePlugin } from './devices/device-registry';
import { CORE_UNIFORMS, MATERIAL_BLOCK_BYTES } from './devices/core/core-uniforms';
import { writeQueueBuffer } from './gpu-buffer-write';
import { authoredColor } from './seg-lighting-presets';
import { irDeviceCode, type IrViewState } from './thermal/ir-view';
import { labConfig } from './config/lab-config';
import type { DeviceInstanceConfig } from './device-instance';
import type { VisualizerLike } from './devices/types';

const MATERIAL_THERMAL_OFFSET = 32;

class DeviceUniformManager {
  device: GPUDevice;
  id: string;
  config: DeviceInstanceConfig;
  visualizer: VisualizerLike;

  materialUniformBuffer!: GPUBuffer;
  coreMaterialBuffer: GPUBuffer | null = null;
  gaugeInstanceBuffer: GPUBuffer | null = null;
  coilMaterialBuffer: GPUBuffer | null = null;
  ringMaterialBuffer: GPUBuffer | null = null;
  coilInstances: GPUBuffer | null = null;

  renderMode = 0;
  /** State for battery charge (solar device) */
  batteryCharge = 0.5;
  /** Solar gauge instance staging, rewritten every frame. */
  private readonly _gaugeData = new Float32Array(12);

  constructor(device: GPUDevice, id: string, config: DeviceInstanceConfig, visualizer: VisualizerLike) {
    this.device = device;
    this.id = id;
    this.config = config;
    this.visualizer = visualizer;
  }

  getRingIndex(): number {
    return getDeviceModeIndex(this.id);
  }

  async setupUniforms(): Promise<void> {
    this.materialUniformBuffer = this.device.createBuffer({ size: MATERIAL_BLOCK_BYTES, usage: GPUBufferUsage.UNIFORM | GPUBufferUsage.COPY_DST });
    this.renderMode = 0;  // 0=rollers, 1=base, 2=stator, 3=wiring

    this.visualizer.profiler?.trackBuffer?.(`device-${this.id}-material`, MATERIAL_BLOCK_BYTES, GPUBufferUsage.UNIFORM);

    // MaterialUniforms: baseColor(3) + pad(1) + glowColor(3) + emission(1), then the IR view's vec4.
    const material = getDevicePlugin(this.id)?.material;
    const baseColor = material?.baseColor ?? this.config.color ?? [0.7, 0.7, 0.75];
    const glowColor = material?.glowColor ?? [0.0, 0.9, 1.0];
    const emission = material?.emission ?? 2.0;
    const extra = CORE_UNIFORMS[this.id];

    const colorMode = this.visualizer.pipelineCache?.colorTargets.mode;
    const materialData = new Float32Array([
      ...authoredColor(baseColor, colorMode),  // baseColor (sRGB pick → working space)
      extra?.pad?.(this) ?? 0, // _pad1 (battery / extra param)
      ...glowColor,        // glowColor
      emission             // emission
    ]);
    writeQueueBuffer(this.device, this.materialUniformBuffer, materialData);

    extra?.setup?.(this);
  }

  /**
   * The IR view's code for this bench (thermal/ir-view.ts), into the last
   * vec4 of every material block its meshes read. Written every frame the
   * view is on; the blocks are zero there otherwise, which is "off".
   */
  private writeThermal(state: IrViewState | null | undefined): void {
    this.visualizer.thermalView ??= labConfig().thermal;
    if (!this.visualizer.thermalView) return;
    this._thermal[0] = irDeviceCode(this.id, state);
    for (const buffer of [this.materialUniformBuffer, this.coreMaterialBuffer, this.coilMaterialBuffer, this.ringMaterialBuffer]) {
      if (buffer) this.device.queue.writeBuffer(buffer, MATERIAL_THERMAL_OFFSET, this._thermal);
    }
  }

  private readonly _thermal = new Float32Array(4);

  /** Per-frame material update: the IR view's code follows the plant, and whatever the bench animates. */
  updateUniforms(energyLevel = 0.0, physicsState?: IrViewState | null): void {
    this.writeThermal(physicsState);
    CORE_UNIFORMS[this.id]?.update?.(this, energyLevel);
  }

  /** Solar's battery gauge; only that bench has the buffer (core-uniforms.ts). */
  updateGaugeBuffer(position: ArrayLike<number>, ringIndex: number): void {
    if (this.gaugeInstanceBuffer) {
      const offset = 1.5;
      const d = this._gaugeData;
      d[0] = position[0] + offset; d[1] = position[1] + 0.5; d[2] = position[2]; d[3] = ringIndex;
      d[4] = 0; d[5] = 0; d[6] = 0; d[7] = 1;   // identity rotation
      d[8] = 1.0; d[9] = 0.9; d[10] = 0.2;     // copperColor (solar gold)
      d[11] = this.batteryCharge;              // greenEmissive slot → reuse for charge visualization
      writeQueueBuffer(this.device, this.gaugeInstanceBuffer, d);
    }
  }
}

export { DeviceUniformManager };
