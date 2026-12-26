/**
 * E-scooter — drawing (lazy chunk, see devices/device-draw.ts): the mesh
 * (e-scooter-mesh.ts), the packets' pipes (e-scooter-paths.ts) and the disc
 * sparks. The plant is e-scooter-plant.ts.
 */

import type { DeviceDrawModule } from '../types';
import type { DevicePhysicsState } from '../../renderers/shared/device-physics';
import { scooterMeshFromState } from './e-scooter-mesh';
import { SCOOTER_PIPES, SCOOTER_SCENE, scooterPacketPosition } from './e-scooter-paths';
import { scooterParticleUniforms } from './e-scooter-plant';

export const mesh: DeviceDrawModule['mesh'] = (s, { time }) => scooterMeshFromState(s, time);

/** CPU packets along the pipes, plus sparks off a working friction disc. */
export const updateEffects: NonNullable<DeviceDrawModule['updateEffects']> = (instance, ctx) => {
  const { budget, pushParticle, time } = ctx;
  const st: Partial<DevicePhysicsState> = instance.physicsState ?? {};
  const flows = scooterParticleUniforms(st);
  const count = Math.floor(budget * 0.35);
  for (let k = 0; k < count; k++) {
    const pos = scooterPacketPosition(k, (k * 0.618) % 1, time, flows);
    if (pos) pushParticle(pos[0], pos[1], pos[2], 2.0 + Math.random());
  }
  const sparks = Math.floor(Math.min(budget * 0.15, (st.scooterBrakeHeatW ?? 0) / 20));
  const h = SCOOTER_SCENE.frontHub;
  for (let k = 0; k < sparks; k++) {
    // Thrown back and down off the disc's trailing edge.
    const th = -Math.PI * (0.55 + 0.35 * Math.random());
    const r = 2.2 + Math.random() * 3;
    pushParticle(h[0] + r * Math.cos(th), h[1] + r * Math.sin(th), 1.6, 1.5 + Math.random() * 2);
  }
  return true;
};

/** An idle pipe parks its packets at the controller, as posScooter does. */
export const particlePosition: NonNullable<DeviceDrawModule['particlePosition']> = (idx, phase, t, p) =>
  scooterPacketPosition(idx, phase, t, p) ?? SCOOTER_PIPES.controller;
