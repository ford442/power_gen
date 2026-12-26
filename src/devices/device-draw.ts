/**
 * Lazy drawing code: a module per bench (`DevicePlugin.loadDraw`, contract in
 * types.ts), bundled into one `bench-draws` chunk (vite.config.js) and fetched
 * the first time something draws a bench. Both renderers go through here; until
 * the chunk lands — a frame or two — the bench is a pad and has no parcels or
 * sprites.
 */

import { packInstance, type DeviceMeshLayout, type InstanceArray } from '../device-mesh-layouts';
import { MATERIAL_LAB_BASE } from './material-roles';
import { reportAppError } from '../app-error';
import type { DeviceDrawModule, DevicePlugin } from './types';

type LoadDraw = NonNullable<DevicePlugin['loadDraw']>;

/** Keyed by the loader itself, so replacing a plugin replaces its drawing too. */
const requests = new Map<LoadDraw, { module: DeviceDrawModule | null; ready: Promise<DeviceDrawModule> }>();

function request(load: LoadDraw): { module: DeviceDrawModule | null; ready: Promise<DeviceDrawModule> } {
  let entry = requests.get(load);
  if (!entry) {
    const started = { module: null as DeviceDrawModule | null, ready: load() };
    started.ready = started.ready.then((m) => (started.module = m));
    requests.set(load, started);
    entry = started;
  }
  return entry;
}

/**
 * The bench's draw module, or null while it is on its way (or when it has
 * none). Synchronous — call it every frame; the first call starts the fetch.
 */
export function deviceDraw(plugin: DevicePlugin | undefined): DeviceDrawModule | null {
  const load = plugin?.loadDraw;
  if (!load) return null;
  const known = requests.has(load);
  const entry = request(load);
  // Reported once: a failed chunk stays failed, the bench keeps its pad and its plant.
  if (!known) entry.ready.catch((err: unknown) => reportAppError(`${plugin.id} drawing`, err));
  return entry.module;
}

/** Fetch a bench's draw module and wait for it (tests, tools). */
export async function loadDeviceDraw(plugin: DevicePlugin | undefined): Promise<DeviceDrawModule | null> {
  return plugin?.loadDraw ? request(plugin.loadDraw).ready : null;
}

const PAD: InstanceArray = [packInstance([0, -0.6, 0], MATERIAL_LAB_BASE, [0, 0, 0, 1], [0.2, 0.22, 0.24], 0.02)];

/** Boot-time mesh of a bench whose drawing is not here yet. */
export const PAD_LAYOUT: DeviceMeshLayout & { cylinders: () => InstanceArray } = { cylinders: () => PAD };
