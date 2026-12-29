struct Uniforms {
        viewProj: mat4x4f,
        time: f32,
        cameraPos: vec3f
      }

      struct DeviceUniforms {
        renderMode: f32,
        posX: f32,
        posY: f32,
        posZ: f32,
        rotation: vec4f,
        timeScale: f32,
        ringIndex: f32,
        batteryCharge: f32,
        isSolar: f32
      }

      struct MaterialUniforms {
        baseColor: vec3f,
        prototypePreset: f32,
        glowColor: vec3f,
        emission: f32,
        /// x: the IR view's code for this bench (common/ir-view.wgsl); 0 = off.
        thermal: vec4f
      }

      struct MaterialEntry {
        baseMetal: vec4f,
        accentRough: vec4f,
        detailParams: vec4f
      }

      @binding(0) @group(0) var<uniform> uniforms: Uniforms;
      @binding(1) @group(1) var<uniform> device: DeviceUniforms;
      @binding(3) @group(1) var<uniform> material: MaterialUniforms;
      @binding(6) @group(0) var<storage, read> materialTable: array<MaterialEntry>;
      // Prefiltered GGX environment (2D array: roughness levels + irradiance),
      // baked at startup by src/ibl-prefilter.js. Declared ahead of the PBR
      // chunks because pbr-eval.wgsl samples these globals directly.
      @binding(7) @group(0) var iblEnvTex: texture_2d_array<f32>;
      @binding(8) @group(0) var iblEnvSampler: sampler;
      // Key-light shadow map (#225 §4) — see common/shadow-pcf.wgsl.
      @binding(9) @group(0) var shadowMap: texture_depth_2d;
      @binding(10) @group(0) var shadowSampler: sampler_comparison;
      @binding(11) @group(0) var<uniform> shadow: ShadowUniforms;

      #include "common/pbr-lighting.wgsl"
      #include "common/pbr-surface.wgsl"
      #include "common/pbr-brdf.wgsl"
      #include "common/pbr-eval.wgsl"
      #include "common/shadow-pcf.wgsl"
      #include "common/ir-view.wgsl"
      #include "generated/seg-layers.wgsl"

      // LightingConfig comes from the chunk above; the PBR helpers take it as a
      // parameter, so this binding can follow them.
      @binding(5) @group(0) var<uniform> lighting: LightingConfig;

      struct FragmentInput {
        @location(0) worldPos: vec3f,
        @location(1) normal: vec3f,
        @location(2) uv: vec2f,
        @location(3) copperColor: vec3f,
        @location(4) greenEmissive: f32,
        @location(5) ringIndex: f32,
        @location(6) scaleXZ: f32,
        @location(7) scaleY: f32,
        @location(8) rollerLocal: vec4f
      }

      const PI: f32 = 3.14159265359;
      const ROLLER_RADIUS: f32 = 0.75;
      const ROLLER_HEIGHT: f32 = 2.8;
      const ROLLER_SEGMENTS: f32 = 8.0;
      const ROLLER_GROOVE_WIDTH: f32 = 0.045;
      const MAT_ALUMINUM: u32 = 17u;
      const MAT_MAGNET: u32 = 18u;

      struct RollerSurface {
        color: vec3f,
        metallic: f32,
        roughness: f32,
        emissive: f32,
      }

      // One layer of a roller end cap or stator ring (generated/seg-layers.wgsl).
      fn layerSurface(layerId: u32, energy: f32, lab: bool) -> RollerSurface {
        var surf: RollerSurface;
        surf.color = segLayerColor(layerId, lab);
        surf.metallic = 0.92;
        surf.roughness = 0.20;
        surf.emissive = 0.0;
        if (layerId == 0u) { surf.emissive = 0.22 * energy; surf.metallic = 0.88; surf.roughness = 0.16; }
        if (layerId == 1u) { surf.metallic = 0.05; surf.roughness = 0.72; }
        return surf;
      }

      // Stator ring. uv = (the ring's pole, layer id), from the vertex stage;
      // `up` = normal.y. The magnet layer is magnetised vertically, so its top
      // face is one pole and its bottom face the other (assumed, ADR-0024).
      fn statorSurface(uv: vec2f, up: f32, lab: bool) -> RollerSurface {
        let layerId = u32(round(uv.y));
        var surf = layerSurface(layerId, 0.0, lab);
        if (layerId == SEG_LAYER_MAGNET) {
          let tint = select(vec3f(0.24, 0.36, 0.72), vec3f(0.76, 0.32, 0.22), uv.x * up > 0.0);
          surf.color = mix(surf.color, tint, 0.42);
        }
        return surf;
      }

      fn statorMaterialId(layerId: u32) -> u32 {
        switch(layerId) {
          case 0u: { return 4u; } // neodymium
          case 1u: { return 3u; } // insulation
          case 2u: { return MAT_MAGNET; }
          default: { return 0u; } // copper
        }
      }

      fn rollerCapShading(localPos: vec3f, energy: f32, lab: bool, northUp: bool, solid: bool) -> RollerSurface {
        let radial = length(localPos.xz) / ROLLER_RADIUS;
        // A Roschin–Godin roller has no layers: one magnet body.
        let layerId = select(segLayerAt(radial), SEG_LAYER_MAGNET, solid);
        var surf = layerSurface(layerId, energy, lab);

        let layerOffset = vec3f(f32(layerId + 1u) * 7.31, radial * 11.73, 0.0);
        let brushed = fbm(localPos * 4.5 + layerOffset);
        surf.color *= 0.90 + brushed * 0.12;

        // Pole wedge on the end face: its colour is this face's pole, and it
        // turns with the roller.
        let theta = atan2(localPos.z, localPos.x);
        let isNorth = northUp == (localPos.y > 0.0);
        let markCenter = select(PI, 0.0, isNorth);
        let dAng = abs(atan2(sin(theta - markCenter), cos(theta - markCenter)));
        let wedge = smoothstep(0.42, 0.18, dAng) * smoothstep(SEG_LAYER_R1 * 0.9, SEG_LAYER_R3, radial);
        // Darker than the copper sleeve, so the wedge reads on every cap layer
        // and the spin shows from above.
        let nTint = vec3f(0.62, 0.20, 0.08);
        let sTint = vec3f(0.10, 0.18, 0.55);
        surf.color = mix(surf.color, select(sTint, nTint, isNorth), wedge * 0.85);
        if (wedge > 0.5) { surf.emissive = max(surf.emissive, 0.12 * energy); }
        return surf;
      }

      fn rollerBarrelShading(localPos: vec3f, northUp: bool, energy: f32, lab: bool,
                             isMagnetStrip: bool) -> RollerSurface {
        let yRel = localPos.y + ROLLER_HEIGHT * 0.5;
        let segmentPitch = ROLLER_HEIGHT / ROLLER_SEGMENTS;
        let cyclePos = fract(yRel / segmentPitch) * segmentPitch;
        let bandHeight = segmentPitch - ROLLER_GROOVE_WIDTH;
        let distToBoundary = min(cyclePos, abs(cyclePos - bandHeight));
        let isGroove = distToBoundary < ROLLER_GROOVE_WIDTH * 0.5 &&
                       yRel > ROLLER_GROOVE_WIDTH && yRel < ROLLER_HEIGHT - ROLLER_GROOVE_WIDTH;

        let theta = atan2(localPos.z, localPos.x);
        let northColor = select(vec3f(0.92, 0.58, 0.35), vec3f(0.78, 0.80, 0.82), lab);
        let southColor = select(vec3f(0.38, 0.45, 0.68), vec3f(0.48, 0.50, 0.54), lab);
        // Magnetised along the axis: one pole at each end.
        let above = smoothstep(-0.10, 0.10, localPos.y);
        var baseColor = mix(southColor, northColor, select(1.0 - above, above, northUp));
        // Two darker quarters and thin stripes: finish, not poles. They show the spin.
        baseColor *= mix(0.80, 1.0, smoothstep(-0.15, 0.15, cos(theta * 2.0)));
        baseColor *= 1.0 - 0.25 * smoothstep(0.92, 0.98, abs(sin(theta * 4.0 + yRel * 0.4)));

        var surf: RollerSurface;
        surf.color = baseColor;
        surf.metallic = 0.94;
        surf.roughness = 0.24;
        surf.emissive = 0.0;

        if (isMagnetStrip) {
          surf.color = mix(vec3f(0.22, 0.24, 0.28), baseColor, 0.35);
          surf.metallic = 0.42;
          surf.roughness = 0.38;
          surf.emissive = 0.12 * energy;
        }
        if (isGroove) {
          surf.color *= 0.48;
          surf.roughness = 0.58;
          surf.emissive = max(surf.emissive, 0.18 * energy);
        }

        let layerOffset = vec3f(3.7, yRel * 2.1, theta * 1.3);
        let brushed = fbm(localPos * 3.2 + layerOffset);
        let oxidation = fbm(localPos * 5.5 + layerOffset * 1.3);
        surf.color = mix(surf.color, vec3f(0.35, 0.28, 0.22), oxidation * 0.22);
        surf.color *= 0.88 + brushed * 0.14;

        // Groove catchlight, fixed to the roller: it turns because the roller
        // does (localPos is the roller's own frame), not on a clock.
        let grooveGlint = smoothstep(0.88, 0.98, abs(sin(theta * 8.0 + yRel * 1.6)));
        surf.color += vec3f(0.95, 0.92, 0.85) * grooveGlint * 0.08 * (0.3 + energy);
        return surf;
      }

      fn sharedMaterialId(mode: i32, renderMode: i32, ringIndex: f32) -> u32 {
        if (mode == 1) { return 8u; }
        if (mode == 2) { return 10u; }
        if (mode == 3) { return 7u; }
        if (mode == 4) { return 9u; }
        if (mode >= 5) { return 1u; }
        if (renderMode == 1) { return 13u; }
        if (renderMode == 3) { return 0u; }
        if (ringIndex < -0.5) { return 1u; }
        if (ringIndex > 10.0) { return MAT_ALUMINUM; }
        return 0u;
      }

      // Location 1: metalness (r) / roughness (g) G-buffer (ADR-0005 WS2) —
      // read by passes/ssr-compute.wgsl to weight reflections by material
      // instead of a Fresnel-only grazing term. See docs/BINDINGS.md.
      struct FragOut {
        @location(0) color: vec4f,
        @location(1) material: vec2f,
      }

      @fragment
      fn main(input: FragmentInput) -> FragOut {
        let mode = i32(round(device.ringIndex));
        let renderMode = i32(round(device.renderMode));
        let energy = clamp(device.timeScale, 0.0, 1.0);
        let overdrive = pow(energy, 1.8);
        let lab = material.prototypePreset > 0.5;

        let devicePos = vec3f(device.posX, device.posY, device.posZ);
        let localPos = input.worldPos - devicePos;
        let V = normalize(uniforms.cameraPos - input.worldPos);

        var baseColor: vec3f;
        var metallic: f32;
        var roughness: f32;
        var emissive: f32;
        var isCopper = false;
        var useAniso = false;
        var useBrush = false;

        // A roller is shaded in its own mesh frame, so the finish, magnet
        // strips and cap wedges are marks that spin with it.
        let rollerPos = mix(localPos, input.rollerLocal.xyz, input.rollerLocal.w);
        let radial = length(rollerPos.xz);
        let isCap = abs(input.normal.y) > 0.85;
        let isShaft = radial < ROLLER_RADIUS * 0.22 && abs(input.normal.y) < 0.2;
        let isBearing = radial > ROLLER_RADIUS * 0.86 && radial < ROLLER_RADIUS * 1.10 && isCap;
        let isMagnetStrip = renderMode == 0 && !isCap && !isShaft &&
                            radial > ROLLER_RADIUS * 1.003 && abs(input.normal.y) < 0.85;

        // poleTintColor (seg-roller-model.ts): north red >= 0.78, south <= 0.48, in both presets.
        let northUp = input.copperColor.r > 0.6;

        if (renderMode == 0 && isCap) {
          let cap = rollerCapShading(rollerPos, energy, lab, northUp, input.uv.y > 0.5);
          baseColor = cap.color; metallic = cap.metallic; roughness = cap.roughness; emissive = cap.emissive;
        } else if (renderMode == 0 && isShaft) {
          baseColor = vec3f(0.68, 0.70, 0.73); metallic = 0.97; roughness = 0.14;
        } else if (renderMode == 0 && isBearing) {
          baseColor = vec3f(0.78, 0.80, 0.83); metallic = 0.96; roughness = 0.12;
          useBrush = true;
        } else if (renderMode == 0 && !isShaft) {
          let barrel = rollerBarrelShading(rollerPos, northUp, energy, lab, isMagnetStrip);
          baseColor = barrel.color; emissive = barrel.emissive; metallic = barrel.metallic;
          roughness = barrel.roughness; isCopper = !isMagnetStrip; useAniso = true; useBrush = true;
        } else if (renderMode == 2) {
          let ring = statorSurface(input.uv, input.normal.y, lab);
          baseColor = ring.color; metallic = ring.metallic; roughness = ring.roughness;
          useBrush = ring.metallic > 0.5;
        } else if (renderMode == 1) {
          if (input.ringIndex > 12.5) {
            baseColor = vec3f(0.50, 0.48, 0.46); metallic = 0.06; roughness = 0.88;
          } else {
            baseColor = vec3f(0.10, 0.11, 0.14); metallic = 0.72; roughness = 0.38;
          }
        } else if (input.ringIndex > 11.5 && input.ringIndex < 12.5) {
          baseColor = vec3f(0.46, 0.50, 0.56); metallic = 0.82; roughness = 0.32;
        } else if (input.ringIndex < -0.5) {
          baseColor = vec3f(0.65, 0.67, 0.70); metallic = 0.96; roughness = 0.14; useBrush = true;
        } else if (input.ringIndex > 10.0) {
          baseColor = vec3f(0.80, 0.82, 0.85); metallic = 0.90; roughness = 0.20; useAniso = true;
        } else {
          baseColor = input.copperColor; metallic = 0.94; roughness = 0.28;
          emissive = input.greenEmissive; isCopper = true; useAniso = true;
        }

        var matId = select(sharedMaterialId(mode, renderMode, input.ringIndex), MAT_MAGNET, isMagnetStrip);
        if (renderMode == 2) { matId = statorMaterialId(u32(round(input.uv.y))); }
        let mat = materialTable[min(matId, 18u)];
        baseColor = mix(baseColor, mat.baseMetal.rgb, 0.42);
        metallic = mix(metallic, mat.baseMetal.a, 0.42);
        roughness = mix(roughness, mat.accentRough.a, 0.42);

        let detailScale = mat.detailParams.x;
        let brushed = fbm(localPos * (detailScale * 0.32));
        let oxidation = fbm(localPos * (detailScale * 0.75 + 9.0));
        baseColor = mix(baseColor, mat.accentRough.rgb, oxidation * mat.detailParams.y * 0.45);
        baseColor *= 0.88 + brushed * 0.14;
        roughness = clamp(roughness + brushed * 0.05 + oxidation * 0.07, 0.04, 1.0);

        var N = normalize(input.normal);
        if (useBrush) {
          N = brushedMetalNormal(N, localPos, detailScale * 0.55, 0.14);
        } else {
          N = detailNormal(N, localPos, detailScale);
        }
        if (renderMode == 1) {
          N = knurlNormal(N, localPos, 48.0, 0.06);
        }

        let upRef = select(vec3f(0.0, 1.0, 0.0), vec3f(1.0, 0.0, 0.0), abs(N.y) > 0.99);
        let T = normalize(cross(upRef, N));
        let B = cross(N, T);
        let keyVis = keyLightVisibility(input.worldPos, normalize(input.normal),
                                        lightDirFromPos(lighting.key.posOrDir));
        // The base colour as it is: evaluatePBR takes a metal's F0 from it and
        // drops its diffuse itself. Zeroed by `metallic` first, metals were black.
        var color = evaluatePBR(N, V, baseColor, metallic, roughness, T, B, lighting, useAniso, keyVis);

        // PBR-friendly emissive / corona (additive after lighting)
        let NdotV = max(dot(N, V), 0.0);
        let bottomGlow = max(0.0, -N.y) * input.greenEmissive * (1.2 + overdrive * 2.0);
        color += vec3f(0.0, 1.0, 0.5) * bottomGlow * (0.6 + NdotV * 0.4);
        color += baseColor * emissive * (0.35 + energy * 0.65);
        if (isCopper) {
          let hot = mix(850.0, 3300.0, clamp(energy * 0.8 + input.greenEmissive * 0.7, 0.0, 1.0));
          color += blackbody(hot) * (0.10 + overdrive * 0.45) * (0.3 + NdotV * 0.7);
        }
        if (input.ringIndex > 11.5 && input.ringIndex < 12.5) {
          color += vec3f(0.04, 0.12, 0.28) * (0.08 + overdrive * 0.12) * NdotV;
        }
        let energyArc = smoothstep(0.65, 1.0, input.greenEmissive) * (0.20 + overdrive * 0.65);
        color += vec3f(0.3, 0.8, 1.0) * energyArc * NdotV;

        // Layered corona halo (rim-weighted, energy-driven) + magnetic Fresnel sheen
        let coronaHalo = pow(1.0 - NdotV, 3.5) * (energy * 0.55 + input.greenEmissive * 0.85);
        color += vec3f(0.06, 0.92, 0.42) * coronaHalo * (0.35 + overdrive * 0.55);
        if (renderMode == 0 && !isCap && !isShaft) {
          let magSheen = pow(1.0 - NdotV, 2.2) * input.greenEmissive * (0.25 + energy * 0.45);
          color += vec3f(0.12, 0.55, 0.95) * magSheen;
        }

        let contactAO = 0.52 + 0.48 * smoothstep(0.0, 2.4, abs(input.worldPos.y - devicePos.y));
        color *= contactAO;

        // IR view: the colour is the temperature, whatever the bench's own shading said.
        if (irOn(material.thermal.x)) {
          color = irShade(material.thermal.x, input.copperColor, NdotV);
          metallic = 0.0;
          roughness = 1.0;
        }

        // HDR scene output — tonemap + bloom handled in post composite pass
        var out: FragOut;
        out.color = vec4f(max(color, vec3f(0.0)), 1.0);
        out.material = vec2f(metallic, roughness);
        return out;
      }
