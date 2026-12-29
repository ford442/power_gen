// ============================================================================
// SEG Enhanced Geometry Module
// ============================================================================
// Drop-in enhancements for the Searl Effect Generator visualization.
// Import the functions you need and call them during setupGeometry() to replace
// or augment the basic primitives with detailed, photo-realistic counterparts.
//
// Based on analysis of real SEG device photographs including:
//   - Roschin & Godin replica (2025 demo)
//   - Bharath tabletop prototype  
//   - Searl original historical photographs
//   - Prof. John Searl's documented 4-layer material composition
//
// USAGE:
//   import {
//     generateBearingShaft, generatePoleBandedRoller, generatePlateWithCutouts,
//     generateSupportStand, generateWireHarness, generateCoilWithWindings,
//     SEGMaterialPresets, EnhancedSEGGeometry
//   } from './seg-enhanced-geometry';
//
//   // In your setupGeometry(), replace simple shapes with detailed ones:
//   const shaft = generateBearingShaft(device, { shaftRadius: 0.6, ... });
//   const roller = generatePoleBandedRoller(device, { bands: 4, ... });
// ============================================================================

import { computeSEGLayout } from './seg-layout';
import { computeSegCoilLayout } from './seg-coil-layout';
import { SEGMaterialPresets } from './seg-materials';
import {
  generateBearingShaft,
  generatePoleBandedRoller,
  generatePlateWithCutouts,
  generateSupportStand,
  generateWireHarness,
  generateCoilWithWindings,
  generateCCorePickupCoil,
  generateMagneticWallShells,
  generateBandedRollerInstances
} from './seg-geometry-generators.js';

export {
  parseSegFrameLevel,
  createSegFrameBuffers,
  computeFrameDimensions
} from './seg-frame-model';

export {
  generateBearingShaft,
  generatePoleBandedRoller,
  generatePlateWithCutouts,
  generateSupportStand,
  generateWireHarness,
  generateCoilWithWindings,
  generateCCorePickupCoil,
  generateMagneticWallShells,
  generateBandedRollerInstances
};

export interface EnhancedSEGGeometryRing {
  count: number;
  radius: number;
}

export interface EnhancedSEGGeometryConfig {
  rings?: EnhancedSEGGeometryRing[];
  [key: string]: unknown;
}

export class EnhancedSEGGeometry {
  device: GPUDevice;
  config: EnhancedSEGGeometryConfig;
  buffers: Record<string, any>;

  constructor(device: GPUDevice, config: EnhancedSEGGeometryConfig) {
    this.device = device;
    this.config = config;
    this.buffers = {};
  }

  async init(): Promise<void> {
    // Central bearing shaft (replaces sphere)
    this.buffers.shaft = generateBearingShaft(this.device, {
      shaftRadius: 0.5,
      shaftHeight: 3.5,
      flangeRadius: 1.8,
      topRingRadius: 1.3,
      segments: 48
    });

    // Pole-banded roller (replaces smooth cylinder)
    this.buffers.roller = generatePoleBandedRoller(this.device, {
      radius: 0.75,
      height: 2.8,
      bands: 8,
      segments: 64
    });

    // Upper plate with cutouts
    // Without rings of its own: the default layout's, and the coil ring that goes with it.
    const layout = computeSEGLayout();
    const coilRing = computeSegCoilLayout(layout);
    const rings = this.config.rings || layout.rings.map((r) => ({
      count: r.count, radius: r.orbitRadiusM * layout.worldScale
    }));
    const rollerCutouts: { angle: number; radius: number; size: number }[] = [];
    for (const ring of rings) {
      for (let i = 0; i < ring.count; i++) {
        rollerCutouts.push({
          angle: (i / ring.count) * Math.PI * 2,
          radius: ring.radius,
          size: 0.85
        });
      }
    }

    this.buffers.upperPlate = generatePlateWithCutouts(this.device, {
      innerRadius: 0.8,
      outerRadius: 6.5,
      thickness: 0.25,
      rollerCutouts,
      boltHoles: 16,
      hasRibs: true,
      ribCount: 8,
      segments: 96
    });

    this.buffers.lowerPlate = generatePlateWithCutouts(this.device, {
      innerRadius: 0.8,
      outerRadius: 6.5,
      thickness: 0.25,
      rollerCutouts,
      boltHoles: 16,
      hasRibs: true,
      ribCount: 8,
      segments: 96
    });

    // Support stand
    this.buffers.stand = generateSupportStand(this.device, {
      legCount: 4,
      legLength: 5.0,
      baseRadius: 3.0,
      height: 3.0,
      segments: 24
    });

    // Coil with visible windings
    this.buffers.coil = generateCoilWithWindings(this.device, {
      majorRadius: coilRing.electromagnet.radius,
      minorRadius: 0.6,
      turns: 60,
      majorSegments: 96
    });

    // C-shaped pickup coil (core, winding bundle, mounting foot)
    this.buffers.cCoreCoil = generateCCorePickupCoil(this.device, {
      jawReach: 1.7,
      coreWidth: 1.8,
      coreHeight: 0.70,
      coreThickness: 0.45,
      armWidth: 0.45,
      windingWidth: 1.4,
      windingHeight: 0.9,
      windingThickness: 0.85
    });

    // Wire harness between coils (8 connections)
    this.buffers.wires = [];
    const coilCount = 8;
    const coilRadius = coilRing.electromagnet.radius;
    for (let i = 0; i < coilCount; i++) {
      const angle1 = (i / coilCount) * Math.PI * 2;
      const angle2 = ((i + 1) / coilCount) * Math.PI * 2;
      this.buffers.wires.push(generateWireHarness(this.device, {
        start: [Math.cos(angle1) * coilRadius, 0.8, Math.sin(angle1) * coilRadius],
        end: [Math.cos(angle2) * coilRadius, 0.8, Math.sin(angle2) * coilRadius],
        radius: 0.035,
        sag: 0.4,
        segments: 16
      }));
    }
  }

  destroy(): void {
    for (const key of Object.keys(this.buffers)) {
      if (key === 'wires') {
        for (const w of this.buffers.wires) {
          w.vertexBuffer?.destroy();
          w.indexBuffer?.destroy();
        }
      } else if (key === 'cCoreCoil') {
        const coil = this.buffers.cCoreCoil;
        for (const part of ['core', 'winding', 'foot']) {
          coil[part]?.vertexBuffer?.destroy();
          coil[part]?.indexBuffer?.destroy();
        }
      } else {
        this.buffers[key]?.vertexBuffer?.destroy();
        this.buffers[key]?.indexBuffer?.destroy();
      }
    }
  }
}


export default {
  SEGMaterialPresets,
  generateBearingShaft,
  generatePoleBandedRoller,
  generatePlateWithCutouts,
  generateSupportStand,
  generateWireHarness,
  generateCoilWithWindings,
  generateCCorePickupCoil,
  generateMagneticWallShells,
  generateBandedRollerInstances,
  EnhancedSEGGeometry
};
