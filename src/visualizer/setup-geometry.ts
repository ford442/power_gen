// Shared mesh buffer setup for all devices + core SEG assembly.
import { getMergedDeviceConfig } from '../devices/device-registry.js';
import {
  MATERIAL_COIL_FORMER,
  MATERIAL_LAB_BASE,
  MATERIAL_STRUCTURAL
} from '../devices/material-roles';
import { DEVICE_MESH_LAYOUTS, TUBE_MESH_RADIUS, TUBE_MESH_HEIGHT } from '../device-mesh-layouts';
import { generateTorus } from '../renderers/shared/primitive-geometry';
import {
  generateBearingShaft,
  generateCoilWithWindings,
  generateCCorePickupCoil,
  generateMagneticWallShells,
  generatePlateWithCutouts,
  generateSupportStand,
  generateWireHarness
} from '../seg-enhanced-geometry';
import {
  generateBoxWithUVs,
  generateCylinder,
  generateCylinderWithUVs,
  generateDisc,
  generateDiscWithUVs
} from './primitives.js';
import { computeSegCoilLayout } from '../seg-coil-layout';
import { buildStatorRingsMesh } from '../seg-stator-model';
import { createDetailedRollerBuffers, ROLLER_DEFAULTS } from '../seg-roller-model';
import {
  createSegFrameBuffers,
  makeFrameInstanceBuffer,
  computeFrameDimensions
} from '../seg-frame-model';
import { writeQueueBuffer } from '../gpu-buffer-write';
import { bindHostMethods } from './bind-host-methods.js';
import type { MultiDeviceVisualizer } from '../multi-device-visualizer.js';

type Host = MultiDeviceVisualizer;
type GeometryBuilder = (config: unknown) => void | Promise<void>;

export const geometrySetupMethods: ThisType<Host> & {
  setupSharedGeometry(): Promise<void>;
  _setupAlternateDeviceSharedMeshes(): Promise<void>;
  setupDefaultPrimitiveGeometry(deviceId: string, config: { color?: unknown }): Promise<void>;
  _setupCoreSEGSharedMeshes(): Promise<void>;
} = {
  async setupSharedGeometry() {
    console.log('Initializing structural mesh geometry layouts...');
    this.deviceGeometryBuffers = this.deviceGeometryBuffers || {};

    // Per-device hooks — never call undefined builders (peltier/mhd are compute-only).
    for (const [deviceId, config] of Object.entries(getMergedDeviceConfig())) {
      if (DEVICE_MESH_LAYOUTS[deviceId]) continue;
      const targetBuilderName = `build${deviceId.toUpperCase()}Geometry`;
      const builderMethod = Reflect.get(this, targetBuilderName) as GeometryBuilder | undefined;

      if (typeof builderMethod === 'function') {
        await builderMethod.call(this, config);
      } else {
        console.log(`[System Neutral]: Bypassing mesh generation for particle-only device: ${deviceId}`);
        await this.setupDefaultPrimitiveGeometry(deviceId, config);
      }
    }

    await this._setupAlternateDeviceSharedMeshes();
    await this._setupCoreSEGSharedMeshes();
  },

  async _setupAlternateDeviceSharedMeshes() {
    if (!this.profiler) return;
    const cylData = generateCylinder(0.8, 2.5, 64);
    const cylVB = this.device.createBuffer({
      size: cylData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, cylVB, cylData.vertices);
    const cylIB = this.device.createBuffer({
      size: cylData.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, cylIB, cylData.indices);
    this.cylinderBuffer = { vertexBuffer: cylVB, indexBuffer: cylIB, indexCount: cylData.indices.length };
    this.profiler.trackBuffer('shared-cylinder-vertices', cylData.vertices.byteLength, GPUBufferUsage.VERTEX);
    this.profiler.trackBuffer('shared-cylinder-indices', cylData.indices.byteLength, GPUBufferUsage.INDEX);

    const tubeData = generateCylinder(TUBE_MESH_RADIUS, TUBE_MESH_HEIGHT, 12);
    const tubeVB = this.device.createBuffer({
      size: tubeData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, tubeVB, tubeData.vertices);
    const tubeIB = this.device.createBuffer({
      size: tubeData.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, tubeIB, tubeData.indices);
    this.deviceTubeBuffer = { vertexBuffer: tubeVB, indexBuffer: tubeIB, indexCount: tubeData.indices.length };
    this.profiler.trackBuffer('device-tube-vertices', tubeData.vertices.byteLength, GPUBufferUsage.VERTEX);

    const torusData = generateTorus(1.0, 0.14, 48, 14);
    const torusVB = this.device.createBuffer({
      size: torusData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, torusVB, torusData.vertices);
    const torusIB = this.device.createBuffer({
      size: torusData.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, torusIB, torusData.indices);
    this.kelvinRingBuffer = { vertexBuffer: torusVB, indexBuffer: torusIB, indexCount: torusData.indices.length };
    this.profiler.trackBuffer('kelvin-ring-vertices', torusData.vertices.byteLength, GPUBufferUsage.VERTEX);

    const panelData = generateDisc(0.05, 5.5, 0.06, 64);
    const panelVB = this.device.createBuffer({
      size: panelData.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, panelVB, panelData.vertices);
    const panelIB = this.device.createBuffer({
      size: panelData.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, panelIB, panelData.indices);
    this.solarPanelBuffer = { vertexBuffer: panelVB, indexBuffer: panelIB, indexCount: panelData.indices.length };
    this.profiler.trackBuffer('solar-panel-vertices', panelData.vertices.byteLength, GPUBufferUsage.VERTEX);
  },

  async setupDefaultPrimitiveGeometry(deviceId: string, config: { color?: unknown }) {
    if (!this.deviceGeometryBuffers || !this.profiler) return;
    if (this.deviceGeometryBuffers[deviceId]) return;

    const data = generateCylinder(0.05, 0.05, 8);
    const vertexBuffer = this.device.createBuffer({
      size: data.vertices.byteLength,
      usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, vertexBuffer, data.vertices);
    const indexBuffer = this.device.createBuffer({
      size: data.indices.byteLength,
      usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, indexBuffer, data.indices);

    this.deviceGeometryBuffers[deviceId] = {
      vertexBuffer,
      indexBuffer,
      indexCount: data.indices.length,
      color: config.color
    };
    this.profiler.trackBuffer(`placeholder-${deviceId}-vertices`, data.vertices.byteLength, GPUBufferUsage.VERTEX);
  },

  async _setupCoreSEGSharedMeshes() {
    if (!this.profiler) return;
    const layout = this.refreshSEGLayout(1.0);
    const ws = layout.worldScale;
    const statorH = layout.statorHeightM * ws;
    const outerR = layout.outerRadiusM * ws;
    const basePlateSize = layout.basePlateRadiusM * ws * 2;
    const frameDims = computeFrameDimensions(layout);
    const { unit, shaftR } = frameDims;
    // Harness circle: just outside the safety cage.
    const coilRadius = frameDims.cageR * 1.06;

    const generators = {
      generateBearingShaft,
      createDetailedRollerBuffers,
      generateSupportStand,
      generateWireHarness,
      generateCoilWithWindings
    };
    for (const [name, fn] of Object.entries(generators)) {
      if (typeof fn !== 'function') {
        throw new Error(`[setupSharedGeometry] Missing geometry generator: ${name}`);
      }
    }

    // UV cylinder shared by pickup/electromagnet coils
    const coilCylData = generateCylinderWithUVs(0.8, 2.5, 64);
    const coilCylVB = this.device.createBuffer({ size: coilCylData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, coilCylVB, coilCylData.vertices);
    const coilCylIB = this.device.createBuffer({ size: coilCylData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, coilCylIB, coilCylData.indices);
    this.coilUVBuffer = { vertexBuffer: coilCylVB, indexBuffer: coilCylIB, indexCount: coilCylData.indices.length };
    this.profiler.trackBuffer('seg-coil-uv-vertices', coilCylData.vertices.byteLength, GPUBufferUsage.VERTEX);
    this.profiler.trackBuffer('seg-coil-uv-indices', coilCylData.indices.byteLength, GPUBufferUsage.INDEX);

    // Industrial base box (UV mesh for enhanced PBR pipeline)
    const baseBoxData = generateBoxWithUVs(basePlateSize, frameDims.baseHeight, basePlateSize);
    const baseBoxVB = this.device.createBuffer({ size: baseBoxData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, baseBoxVB, baseBoxData.vertices);
    const baseBoxIB = this.device.createBuffer({ size: baseBoxData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, baseBoxIB, baseBoxData.indices);
    this.basePlateBuffer = { vertexBuffer: baseBoxVB, indexBuffer: baseBoxIB, indexCount: baseBoxData.indices.length };
    this.profiler.trackBuffer('seg-base-plate-vertices', baseBoxData.vertices.byteLength, GPUBufferUsage.VERTEX);
    this.profiler.trackBuffer('seg-base-plate-indices', baseBoxData.indices.byteLength, GPUBufferUsage.INDEX);

    const baseY = frameDims.baseCenterY;
    this.baseInstanceBuffer = this.device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, this.baseInstanceBuffer, new Float32Array([
      0, baseY, 0,  // position
      0.0,          // ringIndex
      0, 0, 0, 1,   // rotation
      0.08, 0.08, 0.12, // dark base color
      0.0           // emissive
    ]));
    this.profiler.trackBuffer('seg-base-instance', 48, GPUBufferUsage.STORAGE);

    // Detailed SEG roller assembly (pole-banded barrel, shaft, bearings, magnet strips).
    this.enhancedRollerBuffer = createDetailedRollerBuffers(this.device, {
      radius: ROLLER_DEFAULTS.radius,
      height: ROLLER_DEFAULTS.height,
      bands: ROLLER_DEFAULTS.bands,
      segments: ROLLER_DEFAULTS.segments
    });
    this.profiler.trackBuffer('enhanced-roller-vertices', this.enhancedRollerBuffer.vertexBuffer.size, GPUBufferUsage.VERTEX);
    this.profiler.trackBuffer('enhanced-roller-indices', this.enhancedRollerBuffer.indexBuffer.size, GPUBufferUsage.INDEX);

    // Central bearing shaft: stands on the carrier plate, inside the inner
    // stator ring's bore. The flange stays under that ring, the retaining ring
    // narrow enough not to cover it.
    const flangeThickness = unit * 0.2;
    const shaftBottomY = frameDims.carrierTopY + flangeThickness;
    this.coreShaftBuffer = generateBearingShaft(this.device, {
      shaftRadius: shaftR,
      shaftHeight: frameDims.shaftTopY - shaftBottomY,
      centerY: (frameDims.shaftTopY + shaftBottomY) * 0.5,
      flangeRadius: Math.min(shaftR * 2.2, frameDims.ringOrbits[0].statorOuter * 0.95),
      flangeThickness,
      topRingRadius: shaftR * 1.3,
      topRingThickness: unit * 0.2,
      segments: 48
    });
    this.profiler.trackBuffer('core-shaft-vertices', this.coreShaftBuffer.vertexBuffer.size, GPUBufferUsage.VERTEX);

    // Magnetic core: a sleeve on the shaft, showing just above the inner ring
    const magnetData = generateDiscWithUVs(shaftR, shaftR * 1.12, statorH + unit * 0.5, 64);
    const magnetVB = this.device.createBuffer({ size: magnetData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, magnetVB, magnetData.vertices);
    const magnetIB = this.device.createBuffer({ size: magnetData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, magnetIB, magnetData.indices);
    this.coreMagnetBuffer = { vertexBuffer: magnetVB, indexBuffer: magnetIB, indexCount: magnetData.indices.length };

    // Core plates, meshes in place (their instances are identity, so a preset
    // change moves them): the carrier under the rollers, and a top plate cut
    // away to a rim outside the roller envelope — a full disc hid the rings.
    const carrier = generatePlateWithCutouts(this.device, {
      innerRadius: shaftR * 1.05,
      outerRadius: frameDims.carrierRadius,
      thickness: frameDims.carrierThickness,
      centerY: frameDims.carrierTopY - frameDims.carrierThickness * 0.5,
      boltHoles: 0,
      hasRibs: false,
      segments: 96
    });
    const topRim = generatePlateWithCutouts(this.device, {
      innerRadius: frameDims.topPlateInnerR,
      outerRadius: frameDims.topPlateOuterR,
      thickness: unit * 0.2,
      centerY: frameDims.plateY,
      boltHoles: 16,
      boltRadius: unit * 0.16,
      boltCircleRadius: (frameDims.topPlateInnerR + frameDims.topPlateOuterR) * 0.5,
      hasRibs: false,
      segments: 96
    });
    this.coreBottomPlateBuffer = carrier;
    this.coreTopPlateBuffer = topRim;
    for (const [name, plate] of [['bottom', carrier], ['top', topRim]] as const) {
      this.profiler.trackBuffer(`seg-core-${name}-plate-vertices`, plate.vertexBuffer.size, GPUBufferUsage.VERTEX);
      this.profiler.trackBuffer(`seg-core-${name}-plate-indices`, plate.indexBuffer.size, GPUBufferUsage.INDEX);
    }

    // Bolt geometry (small solid cylinder with UVs)
    const boltData = generateDiscWithUVs(0, unit * 0.18, unit * 0.3, 8);
    const boltVB = this.device.createBuffer({ size: boltData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, boltVB, boltData.vertices);
    const boltIB = this.device.createBuffer({ size: boltData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, boltIB, boltData.indices);
    this.coreBoltBuffer = { vertexBuffer: boltVB, indexBuffer: boltIB, indexCount: boltData.indices.length };

    // Anchor bolts (16) on the base plate, between the carrier and its edge
    const boltPositions: number[] = [];
    const boltInstanceData: number[] = [];
    const boltCount = 16;
    const boltRadius = (frameDims.carrierRadius + frameDims.basePlateRadius) * 0.5;
    const boltY = frameDims.baseTopY + unit * 0.15;
    for (let i = 0; i < boltCount; i++) {
      const angle = (i / boltCount) * Math.PI * 2;
      boltPositions.push(Math.cos(angle) * boltRadius, boltY, Math.sin(angle) * boltRadius);
      // Instance: position(3) + ringIndex(1) + rotation(4) + color(3) + emissive(1) = 12 floats
      boltInstanceData.push(
        Math.cos(angle) * boltRadius, boltY, Math.sin(angle) * boltRadius,
        11.0, // ringIndex hack for plate/structural
        0, 0, 0, 1, // rotation
        0.70, 0.72, 0.74, // steel bolt color
        0.0 // emissive
      );
    }
    this.coreBoltPositions = new Float32Array(boltPositions);
    this.coreBoltInstanceBuffer = this.device.createBuffer({
      size: boltInstanceData.length * 4,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, this.coreBoltInstanceBuffer, new Float32Array(boltInstanceData));
    this.profiler.trackBuffer('core-bolt-instances', boltInstanceData.length * 4, GPUBufferUsage.STORAGE);

    // Connection rings (thin annuli, two instances): collars on the
    // shaft, below its retaining ring and just above the flange.
    const ringData = generateDiscWithUVs(shaftR, shaftR * 1.2, unit * 0.12, 48);
    const ringVB = this.device.createBuffer({ size: ringData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, ringVB, ringData.vertices);
    const ringIB = this.device.createBuffer({ size: ringData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, ringIB, ringData.indices);
    this.connectionRingBuffer = { vertexBuffer: ringVB, indexBuffer: ringIB, indexCount: ringData.indices.length };

    this.connectionRingInstances = this.device.createBuffer({
      size: 2 * 48,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, this.connectionRingInstances, new Float32Array([
      // top ring
      0, frameDims.shaftTopY - unit * 0.12, 0,  0.0,
      0, 0, 0, 1,
      0.85, 0.48, 0.25,
      0.0,
      // bottom ring
      0, shaftBottomY + unit * 0.1, 0,  0.0,
      0, 0, 0, 1,
      0.85, 0.48, 0.25,
      0.0
    ]));
    this.profiler.trackBuffer('seg-connection-ring-instances', 2 * 48, GPUBufferUsage.STORAGE);

    // Pickup coils (renderPickupCoils, coil pipeline): 24 small cylinders on
    // the ring the pickup-energy model samples (seg-update.ts). Smaller than
    // the shared electromagnet cylinder so the two read as different parts.
    // Both coil meshes are sized from the coil ring the instances stand on.
    const coilRing = computeSegCoilLayout(layout);
    const pickupData = generateCylinder(coilRing.pickup.meshRadius, coilRing.pickup.meshHeight, 24);
    const pickupVB = this.device.createBuffer({ label: 'seg-pickup-coil-vb', size: pickupData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, pickupVB, pickupData.vertices);
    const pickupIB = this.device.createBuffer({ label: 'seg-pickup-coil-ib', size: pickupData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, pickupIB, pickupData.indices);
    this.pickupCoilBuffer = { vertexBuffer: pickupVB, indexBuffer: pickupIB, indexCount: pickupData.indices.length };

    const emCoilData = generateCylinder(coilRing.electromagnet.meshRadius, coilRing.electromagnet.meshHeight, 24);
    const emCoilVB = this.device.createBuffer({ label: 'seg-electromagnet-vb', size: emCoilData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, emCoilVB, emCoilData.vertices);
    const emCoilIB = this.device.createBuffer({ label: 'seg-electromagnet-ib', size: emCoilData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, emCoilIB, emCoilData.indices);
    this.electromagnetCoilBuffer = { vertexBuffer: emCoilVB, indexBuffer: emCoilIB, indexCount: emCoilData.indices.length };

    // C-shaped pickup coil geometry (core, winding bundle, mounting foot)
    this.cCoreCoilBuffer = generateCCorePickupCoil(this.device, {
      jawReach: statorH * 2.2,
      coreWidth: statorH * 2.4,
      coreHeight: statorH * 1.1,
      coreThickness: statorH * 0.6,
      armWidth: statorH * 0.6,
      windingWidth: statorH * 1.9,
      windingHeight: statorH * 1.2,
      windingThickness: statorH * 1.15
    });

    // Battery gauge (simple cylinder)
    const gaugeData = generateCylinder(0.3, 0.1, 16);
    const gaugeVB = this.device.createBuffer({ size: gaugeData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, gaugeVB, gaugeData.vertices);
    const gaugeIB = this.device.createBuffer({ size: gaugeData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, gaugeIB, gaugeData.indices);
    this.batteryGaugeVertexBuffer = gaugeVB;
    this.batteryGaugeIndexBuffer = gaugeIB;
    this.batteryGaugeIndexCount = gaugeData.indices.length;

    // Support stand — legs span lab bench top → base plate bottom
    this.standBuffer = generateSupportStand(this.device, {
      legCount: 4,
      legRadius: unit * 0.22,
      legLength: outerR * 0.95,
      baseRadius: outerR * 0.52,
      baseThickness: unit * 0.18,
      height: frameDims.standHeight,
      footRadius: unit * 0.55,
      segments: 24,
      platformY: frameDims.baseBottomY
    });

    // Frame assembly (lab bench, columns, control box, safety cage)
    if (this.segFrameLevel !== 'off') {
      this.segFrameBuffers = createSegFrameBuffers(
        this.device,
        layout,
        this.segFrameLevel as 'off' | 'minimal' | 'full'
      ) as Host['segFrameBuffers'];
      this.frameStructuralInstanceBuffer = makeFrameInstanceBuffer(this.device, MATERIAL_STRUCTURAL, [0.74, 0.76, 0.80]);
      this.frameControlInstanceBuffer = makeFrameInstanceBuffer(this.device, MATERIAL_STRUCTURAL, [0.62, 0.64, 0.68]);
      this.frameCageInstanceBuffer = makeFrameInstanceBuffer(this.device, MATERIAL_COIL_FORMER, [0.50, 0.54, 0.60]);
      this.frameLabBenchInstanceBuffer = makeFrameInstanceBuffer(this.device, MATERIAL_LAB_BASE, [0.42, 0.40, 0.38]);
      this.profiler.trackBuffer('seg-frame-structural-inst', 48, GPUBufferUsage.STORAGE);
    }

    // Hybrid glTF housing shell (WebGPU; procedural rollers unchanged)
    if (typeof this.setupGltfAssets === 'function') {
      await this.setupGltfAssets();
    }

    // Wire harnesses (8 wires between coils)
    this.wireBuffers = [];
    const coilCount = 8;
    for (let i = 0; i < coilCount; i++) {
      const angle1 = (i / coilCount) * Math.PI * 2;
      const angle2 = ((i + 1) / coilCount) * Math.PI * 2;
      this.wireBuffers.push(generateWireHarness(this.device, {
        start: [Math.cos(angle1) * coilRadius, unit * 1.2, Math.sin(angle1) * coilRadius],
        end: [Math.cos(angle2) * coilRadius, unit * 1.2, Math.sin(angle2) * coilRadius],
        radius: unit * 0.08, sag: unit * 0.9, segments: 16
      }));
    }

    // Coil with windings
    this.coilWindingBuffer = generateCoilWithWindings(this.device, {
      majorRadius: coilRadius, minorRadius: statorH * 0.85, turns: 60, majorSegments: 96
    });

    // Magnetic wall shells for Roschin–Godin anomalous environmental effects.
    this.magneticWallBuffer = generateMagneticWallShells(this.device, {
      innerRadius: layout.shaftRadiusM * ws * 1.4,
      spacing: statorH * 0.9,
      shellThickness: statorH * 0.1,
      height: outerR * 2.2,
      maxShells: 5,
      segments: 96
    });

    // Stator rings: every ring of the layout merged into one mesh, in scene units.
    const { vertices: ringVertices, indices: ringIndices } = buildStatorRingsMesh(layout);

    const statorRingVB = this.device.createBuffer({ size: ringVertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, statorRingVB, ringVertices);
    const statorRingIB = this.device.createBuffer({ size: ringIndices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, statorRingIB, ringIndices);
    this.statorRingUVBuffer = { vertexBuffer: statorRingVB, indexBuffer: statorRingIB, indexCount: ringIndices.length };
    this.profiler.trackBuffer('seg-stator-ring-vertices', ringVertices.byteLength, GPUBufferUsage.VERTEX);
    this.profiler.trackBuffer('seg-stator-ring-indices', ringIndices.byteLength, GPUBufferUsage.INDEX);

    // Single canonical instance entry for the merged stator-ring mesh.
    this.statorRingInstanceBuffer = this.device.createBuffer({
      size: 48,
      usage: GPUBufferUsage.STORAGE | GPUBufferUsage.COPY_DST
    });
    writeQueueBuffer(this.device, this.statorRingInstanceBuffer, new Float32Array([
      0, 0, 0,       // position
      0.0,           // ringIndex
      0, 0, 0, 1,    // rotation
      0.85, 0.48, 0.25, // copper color
      0.0            // emissive
    ]));
    this.profiler.trackBuffer('seg-stator-ring-instance', 48, GPUBufferUsage.STORAGE);

    // Wiring cylinder with UVs (for enhanced PBR pipeline)
    const wireCylData = generateCylinderWithUVs(0.15, 2.0, 16);
    const wireCylVB = this.device.createBuffer({ size: wireCylData.vertices.byteLength, usage: GPUBufferUsage.VERTEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, wireCylVB, wireCylData.vertices);
    const wireCylIB = this.device.createBuffer({ size: wireCylData.indices.byteLength, usage: GPUBufferUsage.INDEX | GPUBufferUsage.COPY_DST });
    writeQueueBuffer(this.device, wireCylIB, wireCylData.indices);
    this.wiringUVBuffer = { vertexBuffer: wireCylVB, indexBuffer: wireCylIB, indexCount: wireCylData.indices.length };
  }
};

/** Named GPU collaborator — shared mesh uploads (no prototype mixin). */
export class SharedGeometryFactory {
  setupSharedGeometry: typeof geometrySetupMethods.setupSharedGeometry;
  setupDefaultPrimitiveGeometry: typeof geometrySetupMethods.setupDefaultPrimitiveGeometry;
  _setupCoreSEGSharedMeshes: typeof geometrySetupMethods._setupCoreSEGSharedMeshes;
  _setupAlternateDeviceSharedMeshes: typeof geometrySetupMethods._setupAlternateDeviceSharedMeshes;

  constructor(host: MultiDeviceVisualizer) {
    const bound = bindHostMethods(geometrySetupMethods, host);
    this.setupSharedGeometry = bound.setupSharedGeometry;
    this.setupDefaultPrimitiveGeometry = bound.setupDefaultPrimitiveGeometry;
    this._setupCoreSEGSharedMeshes = bound._setupCoreSEGSharedMeshes;
    this._setupAlternateDeviceSharedMeshes = bound._setupAlternateDeviceSharedMeshes;
  }
}

