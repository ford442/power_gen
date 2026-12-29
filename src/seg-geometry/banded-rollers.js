import {
  poleTintColor,
  computeRollerRotation,
  isNorthPole
} from '../seg-roller-model';
import { ringOrbitAngle, rollerBaseAngle } from '../seg-kinematics';

// ----------------------------------------------------------------------------
// 7. ENHANCED ROLLER INSTANCE DATA (for use in update loop)
// ----------------------------------------------------------------------------
// Generates per-roller instance data with material variation for the
// pole banding effect. Each roller gets alternating magnetic pole colors.
//
// Call this inside your update() loop to populate the instance buffer
// with banded roller data instead of uniform copper.
//
// Returns: Float32Array of instance data compatible with existing shader
// Format per instance: position(3) + ringIndex(1) + rotation(4) + color(3) + emissive(1)
// ----------------------------------------------------------------------------
// `phase` is the session's SEG phase (seg-kinematics.ts), never a clock.
export function generateBandedRollerInstances(phase, rings, options = {}) {
  const { prototypePreset = 'showroom' } = options;

  const totalRollers = rings.reduce((sum, r) => sum + r.count, 0);
  const instanceData = new Float32Array(totalRollers * 12);
  let rollerOffset = 0;

  for (const ring of rings) {
    for (let i = 0; i < ring.count; i++) {
      const idx = rollerOffset * 12;
      const angle = rollerBaseAngle({ count: ring.count, index: ring.index ?? 0 }, i) + ringOrbitAngle(ring, phase);

      instanceData[idx] = Math.cos(angle) * ring.radius;
      instanceData[idx + 1] = 0;
      instanceData[idx + 2] = Math.sin(angle) * ring.radius;
      instanceData[idx + 3] = ring.index;

      const rot = computeRollerRotation(angle, ring.radius, ring.scale || ring.radius * 0.3);
      instanceData[idx + 4] = rot[0];
      instanceData[idx + 5] = rot[1];
      instanceData[idx + 6] = rot[2];
      instanceData[idx + 7] = rot[3];

      const color = poleTintColor(ring.index, i, prototypePreset);
      instanceData[idx + 8] = color[0];
      instanceData[idx + 9] = color[1];
      instanceData[idx + 10] = color[2];
      instanceData[idx + 11] = isNorthPole(ring.index, i) ? 0.08 : 0.0;

      rollerOffset++;
    }
  }

  return instanceData;
}
