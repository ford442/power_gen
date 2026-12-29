/**
 * Lazy drawing code: one chunk per bench, fetched the first time something
 * draws it (`DevicePlugin.loadDraw`, contract in types.ts). Both renderers go
 * through here; until the chunk lands — a frame or two — the bench is a pad
 * and has no parcels or sprites.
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

/** While a deep link is being applied: the one bench whose drawing may be fetched. */
let onlyBench: string | null = null;

/**
 * A `?mode=` / `#lab2=` link boots into the overview and focuses its bench a few
 * frames later. Until {@link releaseDeviceDraws}, no other bench starts a fetch,
 * so the link does not download the drawing of every bench the overview shows.
 */
export function holdDeviceDrawsExcept(id: string): void {
  onlyBench = id;
}

export function releaseDeviceDraws(): void {
  onlyBench = null;
}

/**
 * The bench's draw module, or null while it is on its way (or when it has
 * none). Synchronous — call it every frame; the first call starts the fetch.
 */
export function deviceDraw(plugin: DevicePlugin | undefined): DeviceDrawModule | null {
  const load = plugin?.loadDraw;
  if (!load) return null;
  const known = requests.has(load);
  if (!known && onlyBench !== null && plugin.id !== onlyBench) return null;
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
