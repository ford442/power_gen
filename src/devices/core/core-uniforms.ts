/**
 * WebGPU uniform and instance buffers only one core bench has: SEG's core,
 * coil and ring materials, solar's battery gauge. Keyed by id and used by
 * DeviceUniformManager; everything a bench can say with a colour is
 * `DevicePlugin.material` instead.
 */

import { writeQueueBuffer } from '../../gpu-buffer-write';
import { authoredColor } from '../../seg-lighting-presets';
import type { DeviceUniformManager } from '../../device-uniforms';

/** Every material block a mesh shader binds: two vec4 of the pipeline's own, then the IR view's. */
export const MATERIAL_BLOCK_BYTES = 48;

interface UniformHooks {
  /** Fourth float of the material block. */
  pad?: (m: DeviceUniformManager) => number;
  setup?: (m: DeviceUniformManager) => void;
  update?: (m: DeviceUniformManager, energyLevel: number) => void;
}

function trackedBuffer(m: DeviceUniformManager, name: string, size: number, usage: number): GPUBuffer {
  const buffer = m.device.createBuffer({ size, usage: usage | GPUBufferUsage.COPY_DST });
  m.visualizer.profiler?.trackBuffer?.(`device-${m.id}-${name}`, size, usage);
  return buffer;
}

function materialBuffer(m: DeviceUniformManager, name: string, data: number[]): GPUBuffer {
  const buffer = trackedBuffer(m, name, MATERIAL_BLOCK_BYTES, GPUBufferUsage.UNIFORM);
  writeQueueBuffer(m.device, buffer, new Float32Array(data));
  return buffer;
}

const seg: UniformHooks = {
  pad: (m) => (m.visualizer.prototypePreset === 'lab' ? 1.0 : 0.0),
  setup(m) {
    const core = m.config.core;
    if (core) {
      m.coreMaterialBuffer = materialBuffer(m, 'core-material', [
        ...authoredColor(core.baseColor, m.visualizer.pipelineCache?.colorTargets.mode), 0.0,  // baseColor + padding
        ...core.coreColor, 1.5   // coreColor + glowIntensity
      ]);
    }
    // C-shaped pickup coils: up to 24 coils, 3 parts each (core/winding/foot).
    m.coilInstances = trackedBuffer(m, 'coil-instances', 24 * 3 * 48, GPUBufferUsage.STORAGE);
    m.coilMaterialBuffer = materialBuffer(m, 'coil-material', [0.75, 0.45, 0.25, 0, 1.0, 0.55, 0.0, 2.5]);
    m.ringMaterialBuffer = materialBuffer(m, 'ring-material', [0.85, 0.48, 0.25, 0, 0.0, 1.2, 0.6, 1.8]);
  }
};

/** Reused MaterialUniforms upload: solar rewrites its block every frame. */
const solarMaterial = new Float32Array(8);

const solar: UniformHooks = {
  pad: (m) => m.batteryCharge,
  setup(m) {
    // 48 B — matches InstanceData in rollerVertShader (pos+ring+quat+copper+emissive)
    m.gaugeInstanceBuffer = trackedBuffer(m, 'gauge-instance', 48, GPUBufferUsage.STORAGE);
  },
  update(m, energyLevel) {
    const baseColor = authoredColor(
      m.config.color ?? [0.7, 0.7, 0.75],
      m.visualizer.pipelineCache?.colorTargets.mode
    );
    solarMaterial.set(baseColor, 0);
    solarMaterial[3] = m.batteryCharge;
    solarMaterial[4] = 1.0; solarMaterial[5] = 0.9; solarMaterial[6] = 0.4; // glowColor
    solarMaterial[7] = 1.2 + energyLevel * 1.8;                             // emission
    writeQueueBuffer(m.device, m.materialUniformBuffer, solarMaterial);
  }
};

export const CORE_UNIFORMS: Readonly<Record<string, UniformHooks | undefined>> = { seg, solar };
