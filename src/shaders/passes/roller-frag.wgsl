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
        pad1: f32,
        glowColor: vec3f,
        emission: f32,
        /// x: the IR view's code for this bench (common/ir-view.wgsl); 0 = off.
        thermal: vec4f
      }

      struct MaterialEntry {
        baseMetal: vec4f,    // rgb: base, a: metallic
        accentRough: vec4f,  // rgb: accent/decal, a: roughness
        detailParams: vec4f  // x: detailScale, y: oxide strength, z: wear amount
      }

      const PI: f32 = 3.14159265;
      const MATERIAL_COUNT: u32 = 19u;
      const MAT_ALUMINUM: u32 = 17u;
      /// Ceiling on `material.emission` for the flat mesh glow (the particle pass is not capped).
      const MESH_GLOW_MAX: f32 = 0.06;

      #include "common/pbr-lighting.wgsl"
      #include "common/pbr-surface.wgsl"
      #include "common/pbr-brdf.wgsl"
      #include "common/shadow-pcf.wgsl"
      #include "common/ir-view.wgsl"

      @binding(0) @group(0) var<uniform> uniforms: Uniforms;
      // Scene lighting rig (seg-lighting-presets.ts) — only the key direction
      // is read here, so shading and the key-light shadow map agree.
      @binding(5) @group(0) var<uniform> lighting: LightingConfig;
      @binding(1) @group(1) var<uniform> device: DeviceUniforms;
      @binding(3) @group(1) var<uniform> material: MaterialUniforms;
      @binding(6) @group(0) var<storage, read> materialTable: array<MaterialEntry>;
      // Key-light shadow map (#225 §4) — see common/shadow-pcf.wgsl.
      @binding(9) @group(0) var shadowMap: texture_depth_2d;
      @binding(10) @group(0) var shadowSampler: sampler_comparison;
      @binding(11) @group(0) var<uniform> shadow: ShadowUniforms;

      struct FragmentInput {
        @location(0) worldPos: vec3f,
        @location(1) normal: vec3f,
        @location(2) copperColor: vec3f,
        @location(3) greenEmissive: f32,
        @location(4) ringIndex: f32
      }

      // PBR functions — BRDF/surface imported from pbr-wgsl-chunks.js

      fn cylindricalUV(p: vec3f) -> vec2f {
        let u = fract(atan2(p.z, p.x) / (2.0 * PI) + 0.5);
        let v = fract(p.y * 0.33 + 0.5);
        return vec2f(u, v);
      }

      fn triplanarMask(p: vec3f, n: vec3f, scale: f32) -> f32 {
        let an = abs(n);
        let w = an / (an.x + an.y + an.z + 1e-4);
        let nx = fbm(vec3f(p.y, p.z, p.x) * scale);
        let ny = fbm(vec3f(p.x, p.z, p.y) * scale);
        let nz = fbm(vec3f(p.x, p.y, p.z) * scale);
        return nx * w.x + ny * w.y + nz * w.z;
      }

      fn getMaterialId(mode: i32, renderMode: i32, ringIndex: f32) -> u32 {
        if (mode == 1) { return 8u; }   // Heron vessel
        if (mode == 2) { return 10u; }  // Kelvin cans
        if (mode == 3) { return 7u; }   // Solar cell body
        if (mode == 4) { return 9u; }   // Peltier ceramic
        if (mode >= 5) { return 1u; }   // MHD steel
        if (renderMode == 1) { return 13u; }  // SEG base
        if (renderMode == 2) { return MAT_ALUMINUM; }  // SEG stator rings
        if (renderMode == 3) { return 0u; }  // Wiring copper
        if (ringIndex < -0.5) { return 1u; } // Shaft
        if (ringIndex > 99.0 && ringIndex < 101.0) { return 10u; } // Kelvin induction ring
        if (ringIndex > 199.0 && ringIndex < 201.0) { return 7u; } // Solar panel
        if (ringIndex > 10.0) { return MAT_ALUMINUM; } // Structural plate
        return 0u;
      }

      fn getMaterial(id: u32) -> MaterialEntry {
        return materialTable[min(id, MATERIAL_COUNT - 1u)];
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
        let materialId = getMaterialId(mode, renderMode, input.ringIndex);
        let mat = getMaterial(materialId);
        let devicePos = vec3f(device.posX, device.posY, device.posZ);
        let localPos = input.worldPos - devicePos;
        let cylUV = cylindricalUV(localPos);

        var baseColor = mat.baseMetal.rgb;
        var metallic = mat.baseMetal.a;
        var roughness = clamp(mat.accentRough.a, 0.05, 1.0);

        let V = normalize(uniforms.cameraPos - input.worldPos);

        if (mode == 0 && materialId == 0u) {
          baseColor = mix(baseColor, input.copperColor, 0.55);
          let rollerTemp = mix(820.0, 3200.0, clamp(energy * 0.75 + input.greenEmissive * 0.9, 0.0, 1.0));
          baseColor = mix(baseColor, baseColor + blackbody(rollerTemp) * 0.45, energy);
        }

        let brushed = fbm(localPos * (mat.detailParams.x * 0.32));
        let oxidation = fbm(localPos * (mat.detailParams.x * 0.75 + 9.0));
        baseColor = mix(baseColor, mat.accentRough.rgb, oxidation * mat.detailParams.y);
        baseColor *= 0.90 + brushed * 0.16;
        roughness = clamp(roughness + oxidation * 0.08 + brushed * 0.06, 0.05, 1.0);

        var detailN = detailNormal(normalize(input.normal), localPos, mat.detailParams.x);
        if (renderMode == 0 || renderMode == 2) {
          detailN = brushedMetalNormal(detailN, localPos, mat.detailParams.x * 0.5, 0.12);
        }

        var decalMask = 0.0;
        let triMask = triplanarMask(localPos, detailN, 0.9);

        if (renderMode == 1 || renderMode == 2) {
          let theta = atan2(localPos.z, localPos.x) / (2.0 * PI) + 0.5;
          let rivetSector = abs(fract(theta * 24.0) - 0.5);
          let rivetRadial = abs(length(localPos.xz) - 3.2);
          let rivets = smoothstep(0.08, 0.01, rivetSector) * smoothstep(0.12, 0.0, rivetRadial);
          decalMask += rivets * 0.8;
        }

        if (mode == 1) {
          let labelBand = smoothstep(0.40, 0.44, cylUV.y) * (1.0 - smoothstep(0.56, 0.60, cylUV.y));
          let stamp = step(0.74, fract(cylUV.x * 14.0 + triMask * 0.5));
          decalMask += labelBand * stamp * 0.7;
          let meniscus = smoothstep(0.47, 0.50, cylUV.y) * (1.0 - smoothstep(0.50, 0.54, cylUV.y));
          let causticBands = 0.5 + 0.5 * sin(cylUV.x * 48.0 + uniforms.time * 2.1 + triMask * 2.0);
          baseColor = mix(baseColor, vec3f(0.86, 0.92, 0.97), meniscus * (0.28 + energy * 0.25));
          baseColor += vec3f(0.12, 0.22, 0.30) * causticBands * pow(energy, 1.3) * 0.32;
          metallic = mix(metallic, 0.08, 0.7);
          roughness = mix(roughness, 0.10, 0.55 + energy * 0.25);
        } else if (mode == 2) {
          let canBand = smoothstep(0.30, 0.34, cylUV.y) * (1.0 - smoothstep(0.66, 0.70, cylUV.y));
          let stripe = step(0.82, fract(cylUV.x * 28.0));
          decalMask += canBand * stripe * 0.65;
          let dripTip = smoothstep(0.86, 0.90, cylUV.y) * (1.0 - smoothstep(0.95, 0.99, cylUV.y));
          baseColor = mix(baseColor, vec3f(0.78, 0.82, 0.88), dripTip * (0.35 + energy * 0.45));
        } else if (mode == 3) {
          if (input.ringIndex > 199.0 && input.ringIndex < 201.0) {
            // Solar panel: grid cells + anti-reflection sheen
            let grid = fract(cylUV * vec2f(24.0, 24.0));
            let cell = step(0.88, grid.x) + step(0.88, grid.y);
            let sheen = pow(1.0 - max(dot(detailN, V), 0.0), 3.0);
            baseColor = mix(vec3f(0.06, 0.10, 0.18), vec3f(0.12, 0.18, 0.28), cell * 0.35);
            baseColor += vec3f(0.15, 0.25, 0.45) * sheen * (0.2 + device.batteryCharge * 0.5);
            metallic = 0.35;
            roughness = 0.22;
          } else if (input.ringIndex > 99.0 && input.ringIndex < 101.0) {
            // Kelvin torus ring: copper induction glow
            let pulse = 0.5 + 0.5 * sin(uniforms.time * 5.0 + localPos.y * 3.0);
            baseColor = mix(vec3f(0.85, 0.52, 0.22), vec3f(1.0, 0.72, 0.35), pulse * energy);
            metallic = 0.88;
            roughness = 0.18;
          } else {
            let lens = sin(cylUV.x * 180.0) * sin(cylUV.y * 160.0);
            detailN = normalize(detailN + vec3f(0.0, lens * 0.14, 0.0));
            baseColor += vec3f(0.05, 0.08, 0.11) * (lens * 0.5 + 0.5);
            let thermalGradient = clamp(cylUV.y * 1.15 - 0.1, 0.0, 1.0);
            baseColor = mix(baseColor, vec3f(0.35, 0.16, 0.08), thermalGradient * device.batteryCharge * 0.33);
            baseColor = mix(baseColor, input.copperColor, 0.55);
            baseColor += input.copperColor * input.greenEmissive * 0.85;
          }
        } else if (mode == 4) {
          // Peltier: each body takes its instance colour, which the plant sets
          // from that body's temperature (devices/core/peltier-mesh.ts). No
          // painted hot-below / cold-above gradient: reverse the current and
          // the colours swap because the temperatures do.
          let grid = fract(cylUV * vec2f(18.0, 10.0));
          let junction = step(0.92, grid.x) + step(0.92, grid.y);
          decalMask += min(junction, 1.0) * 0.25;
          baseColor = mix(baseColor, input.copperColor, 0.85);
          // Anodised-metal response: this pass's diffuse term is albedo·π·light,
          // which washes a pale dielectric out to white and the tint with it.
          metallic = 0.75;
          roughness = 0.45;
        } else if (mode == 5) {
          // MHD magnet: north / south pole pieces and the steel yoke take their
          // instance colour. No moving stripes — the flow is the parcels in the
          // gap (particle-compute.wgsl posMhd), not a pattern on the iron.
          baseColor = mix(baseColor, input.copperColor, 0.7);
          metallic = mix(metallic, 0.4, 0.5);
        } else if (mode >= 6) {
          // Quanta plugin benches: every part packs its own colour (packInstance —
          // copper winding, steel base, magnet poles…). Without this they all fell
          // through to the one steel entry of the table and read as a single solid.
          baseColor = mix(baseColor, input.copperColor, 0.85);
          baseColor += input.copperColor * input.greenEmissive * 0.85;
          metallic = mix(metallic, 0.55, 0.5);
          let channelRaw = abs(sin(localPos.x * 5.0 - localPos.z * 8.5 + uniforms.time * 3.6));
          let channelFw = max(fwidth(channelRaw), 0.01);
          let channel = 1.0 - smoothstep(0.26 - channelFw, 0.26 + channelFw, channelRaw);
          baseColor += vec3f(0.18, 0.72, 1.0) * channel * pow(energy, 1.4) * 0.42;
        }

        baseColor = mix(baseColor, vec3f(0.93, 0.93, 0.90), decalMask * 0.35);
        roughness = clamp(roughness - decalMask * 0.08, 0.05, 1.0);

        let NdotV = max(dot(detailN, V), 0.0);
        let edgeWear = pow(1.0 - NdotV, 2.0) * mat.detailParams.z;
        baseColor = mix(baseColor, mat.accentRough.rgb, edgeWear * 0.65);
        if (renderMode == 1 || renderMode == 2) {
          baseColor *= 1.0 - edgeWear * 0.12;
        }

        // PBR common
        let f0 = mix(vec3f(0.04), baseColor, metallic);
        let albedo = mix(baseColor, vec3f(0.0), metallic);

        // Key light: the preset's key direction (directional, normalize(pos)),
        // the same one shadow-map.ts fits the key-light shadow to. Colour and
        // intensity stay this pass's own.
        let L1 = normalize(lighting.key.posOrDir);
        let keyVis = keyLightVisibility(input.worldPos, normalize(input.normal), L1);
        let H1 = normalize(V + L1);
        let NdotL1 = max(dot(detailN, L1), 0.0);
        let NdotH1 = max(dot(detailN, H1), 0.0);
        let D1 = distributionGGX(NdotH1, roughness);
        let G1 = geometrySmith(NdotV, NdotL1, roughness);
        let F1 = fresnelSchlick(max(dot(H1, V), 0.0), f0);
        let specular1 = (D1 * G1 * F1) / (4.0 * NdotV * NdotL1 + 0.001);
        let kD1 = (vec3f(1.0) - F1) * (1.0 - metallic);

        // Fill light (softer, opposite side)
        let L2 = normalize(vec3f(-0.5, 0.3, -0.5));
        let H2 = normalize(V + L2);
        let NdotL2 = max(dot(detailN, L2), 0.0);
        let NdotH2 = max(dot(detailN, H2), 0.0);
        let D2 = distributionGGX(NdotH2, roughness);
        let G2 = geometrySmith(NdotV, NdotL2, roughness);
        let F2 = fresnelSchlick(max(dot(H2, V), 0.0), f0);
        let specular2 = (D2 * G2 * F2) / (4.0 * NdotV * NdotL2 + 0.001);
        let kD2 = (vec3f(1.0) - F2) * (1.0 - metallic);

        // Rim light
        let rimFactor = pow(1.0 - NdotV, 3.0) * (0.6 + overdrive * 0.5);
        let rimLight = vec3f(0.4, 0.5, 0.6) * rimFactor;

        // Combine
        let diffuse = albedo * PI * (
          kD1 * NdotL1 * vec3f(1.0, 0.95, 0.9) * 1.2 * keyVis +
          kD2 * NdotL2 * vec3f(0.6, 0.7, 0.9) * 0.4
        );

        let specular = (
          specular1 * vec3f(1.0, 0.95, 0.9) * 1.2 * NdotL1 * keyVis +
          specular2 * vec3f(0.6, 0.7, 0.9) * 0.4 * NdotL2
        );

        let ambient = albedo * 0.25 * vec3f(0.15, 0.18, 0.22);
        let R = reflect(-V, detailN);
        let upBlend = clamp(R.y * 0.5 + 0.5, 0.0, 1.0);
        let envCol = mix(vec3f(0.10, 0.09, 0.07), vec3f(0.42, 0.52, 0.68), upBlend);
        let ibl = envCol * fresnelSchlick(NdotV, f0) * (1.0 - roughness * roughness) * 0.55;
        var color = ambient + diffuse + specular + rimLight + ibl;
        
        // GREEN EMISSIVE GLOW on bottom half of roller (LED underglow effect)
        let bottomGlow = max(0.0, -detailN.y) * input.greenEmissive * (1.8 + overdrive * 2.8);
        let greenGlow = vec3f(0.0, 1.2, 0.6) * bottomGlow;
        let plasmaRim = vec3f(0.25, 1.0, 0.65) * pow(1.0 - NdotV, 4.0) * (0.25 + overdrive * 1.2);
        
        // Add material emission. The block is shared with the particle pass, whose
        // glow wants the full `emission` (device-uniforms.ts defaults it to a cyan 2.0).
        // Added flat to every fragment of a mesh that is ≥ 0.36 per channel: it floods the
        // copper / steel / magnet colours and a bench reads as one cyan solid. Capped to a
        // faint accent so a mesh keeps its own colour; the particles are not capped.
        let meshGlow = min(material.emission, MESH_GLOW_MAX);
        color = color + material.glowColor * meshGlow * (0.2 + energy * 0.8);
        
        // Add the green LED underglow
        color = color + greenGlow + plasmaRim;

        if (mode == 2) {
          let coronaPulse = 0.5 + 0.5 * sin(uniforms.time * 10.0 + localPos.y * 4.0);
          let branchRaw = abs(sin(localPos.y * 7.0 + localPos.x * 3.2 + uniforms.time * 14.0));
          let branchFw = max(fwidth(branchRaw), 0.015);
          let branch = 1.0 - smoothstep(0.18 - branchFw, 0.18 + branchFw, branchRaw);
          color += vec3f(0.65, 0.88, 1.2) * overdrive * coronaPulse * 1.4;
          color += vec3f(0.80, 0.92, 1.18) * branch * pow(energy, 1.5) * 1.1;
        } else if (mode == 1) {
          let fresnel = pow(1.0 - NdotV, 4.0);
          let shimmer = 0.5 + 0.5 * sin(uniforms.time * 2.3 + cylUV.x * 18.0);
          let caustic = 0.5 + 0.5 * sin(cylUV.x * 56.0 + uniforms.time * 3.0 + triMask * 3.0);
          color += vec3f(0.40, 0.70, 0.95) * energy * shimmer * 0.35;
          color += vec3f(0.72, 0.88, 1.0) * fresnel * (0.10 + pow(energy, 1.35) * 0.75);
          color += vec3f(0.20, 0.45, 0.85) * caustic * pow(energy, 1.4) * 0.28;
        } else if (mode == 3) {
          let thermal = (localPos.y * 0.08 + 0.5) * energy;
          let fresnel = pow(1.0 - NdotV, 5.0);
          let lensSparkle = 0.5 + 0.5 * sin(cylUV.x * 240.0 + cylUV.y * 220.0 + uniforms.time * 4.0);
          color += vec3f(1.0, 0.78, 0.36) * clamp(thermal, 0.0, 1.0) * 0.55;
          color += vec3f(0.35, 0.58, 1.0) * fresnel * (0.12 + device.batteryCharge * 0.65);
          color += vec3f(1.0, 0.86, 0.52) * lensSparkle * pow(max(energy, device.batteryCharge), 1.45) * 0.20;
        } else if (mode == 4) {
          // The colour is the reading here, so it must not depend on the rig:
          // most of the fragment is the body's temperature colour, unlit, the
          // way a thermal camera shows it; the lit term keeps the shape.
          color = mix(color, input.copperColor, 0.7);
        } else if (mode >= 6) {
          let flowRaw = abs(sin(localPos.x * 4.5 - localPos.z * 7.5 + uniforms.time * 5.0));
          let flowFw = max(fwidth(flowRaw), 0.015);
          let flowLine = 1.0 - smoothstep(0.24 - flowFw, 0.24 + flowFw, flowRaw);
          color += vec3f(0.15, 0.68, 1.0) * flowLine * pow(energy, 1.45) * 0.95;
        }

        // IR view: the colour is the temperature, whatever the bench's own shading said.
        if (irOn(material.thermal.x)) {
          color = irShade(material.thermal.x, input.copperColor, NdotV);
          metallic = 0.0;
          roughness = 1.0;
        }

        var out: FragOut;
        out.color = vec4f(color, 1.0);
        out.material = vec2f(metallic, roughness);
        return out;
      }
