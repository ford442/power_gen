import type { DevicePlugin } from '../types';

export const mhdComputeRawEnergy: NonNullable<DevicePlugin['computeRawEnergy']> = (instance, ctx) => {
  const flowN = instance.physicsState?.mhdFlowU != null
    ? Math.min(1.0, instance.physicsState.energyLevel ?? 0)
    : null;
  return flowN != null
    ? Math.min(1.0, flowN * 0.65 + ctx.speedNorm * 0.2 + ctx.overdriveBoost * 0.35)
    : Math.min(1.0, ctx.speedNorm * 0.5 + ctx.overdriveBoost * 0.5);
};
