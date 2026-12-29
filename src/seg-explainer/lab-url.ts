/**
 * Shareable lab links — capture the running lab as LabConfig share fields and
 * apply them back (#224 §1).
 *
 * New links are `#lab2=` (src/config/share-link.ts: deflate-raw + base64url of
 * the non-default share fields, so seed, coupling flags, look, layouts, mode,
 * setpoints and tour step all ride along). Legacy `#lab=v1;…` links still load:
 * they decode in src/config/lab-hash-v1.ts and enter the same LabConfig
 * precedence. Both arrive here as `Partial<LabConfig>` — one apply path.
 *
 * `tour` plays the tour that belongs to `mode` (see TOUR_BY_MODE) — the SEG
 * tour unless the device has one of its own.
 */

import { currentChallengeId } from '../challenges/current';
import { LAB_TOURS, type LabTourKey, type SEGTourPlayer } from './seg-tour-player';
import { applySetpoint, readSetpoint, setpointById } from '../setpoint-sliders';
import { DEVICE_SETPOINTS, MODE_BUTTON_CHROME } from '../../generated/device-catalog';
import { segPolaritySign } from '../physics/seg-roller-plant';
import { showLabNotice } from '../lab-notice';
import { reportAppError } from '../app-error';
import { labConfig, primeShareHash, sanitizeFields, type LabConfig } from '../config/lab-config';
import { currentShareHash, pageUrlWithoutHash, replacePageHash } from '../config/share-url';
import { decodeLabHashV1, labHashV1ToConfig, type LabHashState } from '../config/lab-hash-v1';
import { encodeShareHash } from '../config/share-link';
import { getSimulationSeed, setSimulationSeed } from '../telemetry/deterministic-rng';

export {
  LAB_URL_VERSION,
  LAB_PARAM_RANGES,
  encodeLabHash,
  type LabHashState,
  type LabHashOptions
} from '../config/lab-hash-v1';
export { decodeShareHash, encodeShareHash } from '../config/share-link';
export { bootLiveFields } from '../config/lab-config';

/** Legacy `#lab=` decode (defaults to this page's hash, for older callers). */
export function decodeLabHash(hash: string = currentShareHash()): LabHashState | null {
  return decodeLabHashV1(hash);
}

/**
 * Devices with their own guided tour, derived from the one tour registry in
 * `seg-tour-player.ts` — a new script does not need editing here. Anything not
 * listed shares the SEG tour, which is also the fallback when the device's own
 * player has not initialised.
 */
const TOUR_BY_MODE: Record<string, LabTourKey> = Object.fromEntries(
  LAB_TOURS.filter((t) => t.mode).map((t) => [t.mode as string, t.key])
);

/** Every tour handle currently on `window`, in registry order. */
function livePlayers(): SEGTourPlayer[] {
  const w = window as Window & Partial<Record<LabTourKey, SEGTourPlayer>>;
  return LAB_TOURS.map((t) => w[t.key]).filter((p): p is SEGTourPlayer => !!p);
}

function tourForMode(mode?: string | null): SEGTourPlayer | null {
  const key = mode ? TOUR_BY_MODE[mode] : undefined;
  const w = window as Window & Partial<Record<LabTourKey, SEGTourPlayer>>;
  return (key && w[key]) || window.segTour || null;
}

/** `overview` or any registered bench (catalog + plugins), on either renderer. */
function isKnownMode(mode: string, v: Window['multiVisualizer']): boolean {
  if (mode === 'overview') return true;
  if (v?.devices && Object.prototype.hasOwnProperty.call(v.devices, mode)) return true;
  return MODE_BUTTON_CHROME.some((m) => m.id === mode);
}

/**
 * Apply share fields to the live dashboard. Every field is optional and
 * idempotent: what is already on screen is left alone (no layout rebuild for
 * the layout that is showing). The order matters — the lab-mode bundle first,
 * so the link's own flags then win over it; mode before the bench setpoints
 * and the tour that belong to it.
 */
export async function applyLabConfig(c: Partial<LabConfig>): Promise<void> {
  const v = window.multiVisualizer;

  if (c.labMode && typeof window.setLabMode === 'function' && window.getLabMode?.() !== c.labMode) {
    window.setLabMode(c.labMode);
  }

  if (c.layout) {
    const current = v?.getSEGLayoutPreset?.() ?? v?.segLayoutPreset;
    if (current !== c.layout) {
      if (v?.setSEGLayoutPreset) await v.setSEGLayoutPreset(c.layout);
      else if (typeof window.setSEGLayout === 'function') await window.setSEGLayout(c.layout);
    }
  }

  if (c.segPolarity && window.segOperator) window.segOperator.segPolarity = segPolaritySign(c.segPolarity);
  if (c.segForces != null && v?.session) v.session.segForces = c.segForces;

  if (c.heronLayout && v?.setHeronLayoutPreset && v.heronLayoutPreset !== c.heronLayout) {
    v.setHeronLayoutPreset(c.heronLayout);
  }

  if (c.look && typeof window.setLightingLook === 'function' && v?.lightingLook !== c.look) {
    window.setLightingLook(c.look);
  }
  if (c.frame && typeof window.setSegFrameLevel === 'function' && v?.segFrameLevel !== c.frame) {
    window.setSegFrameLevel(c.frame);
  }

  if (c.fieldCoupling != null) window.setFieldCoupling?.(c.fieldCoupling);
  if (c.chargeCoupling != null) window.setChargeCoupling?.(c.chargeCoupling);
  if (c.energyCoupling != null) v?.energyNetwork?.setCouplingEnabled?.(c.energyCoupling);
  // A lazy chunk: linked before the setpoints and the shared day below need it.
  if (c.homeMobility != null) await window.setHomeMobility?.(c.homeMobility);

  if (c.seed != null && getSimulationSeed() !== c.seed) setSimulationSeed(c.seed, false);

  // An unknown bench would leave an empty scene under a footer that names it
  // (#280 B2): say so and show the overview instead.
  if (c.mode && !isKnownMode(c.mode, v)) {
    showLabNotice(
      `There is no bench called "${c.mode}" — showing the overview. Pick a bench from Simulation Mode on the left.`,
      'warn',
      { id: 'unknown-mode' }
    );
    c = { ...c, mode: 'overview' };
  }
  if (c.mode && typeof window.setMode === 'function') {
    window.setMode(c.mode);
  }

  // Setpoints go through the same catalog path as the sliders, so a shared link
  // pins exactly what the slider would (and shows on it).
  for (const [id, value] of Object.entries(c.setpoints ?? {})) {
    const sp = setpointById(id);
    if (sp) applySetpoint(sp, value);
  }
  if (c.homeMobility && c.homeMobilityState) v?.session?.mobility?.applyShare(c.homeMobilityState);

  // WebGL2 keeps a `.physics` alias of `physicsState`.
  const halbachDevice = v?.devices?.['halbach-viz'];
  const halbach = halbachDevice?.physicsState ?? halbachDevice?.physics;
  if (c.halbachLinear != null && halbach) {
    const layout = c.halbachLinear ? 'linear' : 'ring';
    if ((halbach.halbachLayout ?? 'ring') !== layout) {
      halbach.halbachLayout = layout;
      halbach.halbachFieldLines = null; // forces a geometry refresh next step
    }
  }

  const op = window.segOperator;
  if (op) {
    if (c.drive != null) {
      op.targetDrive = c.drive;
      const dc = document.getElementById('driveControl') as HTMLInputElement | null;
      const dv = document.getElementById('driveVal');
      if (dc) dc.value = String(Math.round(c.drive * 100));
      if (dv) dv.textContent = `${Math.round(c.drive * 100)}%`;
    }
    if (c.field != null) {
      window.explainerState?.setBaseFieldStrength(c.field);
      const fc = document.getElementById('fieldControl') as HTMLInputElement | null;
      if (fc) fc.value = String(Math.round(c.field * 100));
    }
  }

  if (c.bmult != null && window.explainerState) {
    window.explainerState.setFieldMultiplier(c.bmult);
    const el = document.getElementById('explainerBMult') as HTMLInputElement | null;
    if (el) el.value = String(c.bmult);
  }

  if (c.classroom != null && window.explainerState && window.explainerState.classroomMode !== c.classroom) {
    window.explainerState.setClassroomMode(c.classroom);
    const cb = document.getElementById('explainerClassroom') as HTMLInputElement | null;
    if (cb) cb.checked = c.classroom;
  }

  if (c.highlight && window.explainerState) {
    window.explainerState.setHighlight(c.highlight);
    window.segAnnotations?.setEnabled(true);
  }

  const tour = tourForMode(c.mode);
  const step = c.tourStep ?? null;
  // The scripts are a lazy chunk; the step lookup below needs this one's.
  if (tour && (c.tour || c.highlight || step != null)) await tour.ready().catch(() => undefined);
  if (c.tour && tour) {
    if (c.highlight) {
      const idx = tour._findStepForHighlight(c.highlight);
      await tour.goToStep(idx >= 0 ? idx : (step ?? 0));
    } else {
      await tour.goToStep(step ?? 0);
    }
  } else if (c.highlight && tour) {
    tour.goToStepForHighlight(c.highlight);
  } else if (step != null && tour) {
    await tour.goToStep(step);
  }

  // Circuit Lab (#256): after the mode, so the wired bench exists. Its own
  // lazy chunk — a link without a circuit never fetches it.
  if (c.circuit !== undefined && (c.circuit !== null || window.multiVisualizer?.session?.circuitShare)) {
    const { applyCircuitConfig } = await import('../circuit/session-circuit');
    await applyCircuitConfig(c.circuit);
  }

  // Hardware twin calibration profile (#257): the estimator uses it from now on.
  if (c.twinProfile !== undefined) window.multiVisualizer?.session?.twin?.applyProfile(c.twinProfile);

  // The panel is a lazy chunk; a link must still apply if it cannot load — but say so.
  if (c.experiment) window.lab?.openExperiment?.(c.experiment).catch((err: unknown) => reportAppError('lab-url', err));
  if (c.challenge) window.lab?.openChallenges?.(c.challenge).catch((err: unknown) => reportAppError('lab-url', err));
}

/** Legacy entry point: apply a decoded `#lab=v1` state. */
export async function applyLabState(lab: LabHashState | null | undefined): Promise<void> {
  if (!lab) return;
  await applyLabConfig(sanitizeFields(labHashV1ToConfig(lab), true));
}

/** Only *pinned* targets are shareable; a free-running live value is a transient. */
function pinnedSetpoints(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const sp of DEVICE_SETPOINTS) {
    const value = readSetpoint(sp);
    if (value != null) out[sp.id] = value;
  }
  return out;
}

/**
 * The running lab as share fields: what is on screen (live state) plus the
 * boot choices that shape the run (backend, prototype, seed). Defaults are
 * dropped by the encoder, so this can be generous.
 */
export function captureShareConfig(): Partial<LabConfig> {
  const v = window.multiVisualizer;
  const op = window.segOperator;
  const es = window.explainerState;
  const boot = labConfig();
  const halbachDevice = v?.devices?.['halbach-viz'];
  const halbach = halbachDevice?.physicsState ?? halbachDevice?.physics;
  // Capture whichever tour is actually running, so a shared link reopens on the
  // same step of the same device tour rather than always the SEG one.
  const activeTour = livePlayers().find((t) => t.playing) ?? window.segTour;
  const setpoints = pinnedSetpoints();
  const raw: Record<string, unknown> = {
    wasmPhysics: boot.wasmPhysics,
    prototype: boot.prototype,
    seed: getSimulationSeed(),
    labMode: window.getLabMode?.() ?? boot.labMode,
    mode: v?.currentView || 'seg',
    layout: v?.getSEGLayoutPreset?.() ?? v?.segLayoutPreset,
    segPolarity: (op?.segPolarity ?? 1) < 0 ? 'same' : 'alternating',
    segForces: v?.session?.segForces ?? boot.segForces,
    heronLayout: v?.heronLayoutPreset,
    look: v?.lightingLook ?? boot.look,
    frame: v?.segFrameLevel ?? boot.frame,
    fieldCoupling: v?.fieldNetwork?.couplingEnabled ?? boot.fieldCoupling,
    chargeCoupling: v?.chargeNetwork?.couplingEnabled ?? boot.chargeCoupling,
    energyCoupling: v?.energyNetwork?.couplingEnabled ?? boot.energyCoupling,
    homeMobility: v?.session?.mobility?.couplingEnabled ?? boot.homeMobility,
    homeMobilityState: v?.session?.mobility?.share() ?? undefined,
    drive: op?.targetDrive ?? 0.5,
    field: es?.baseFieldStrength ?? op?.magneticFieldStrength ?? 0.5,
    bmult: es?.fieldMultiplier ?? 1,
    classroom: es?.classroomMode || undefined,
    highlight: es?.highlightId || undefined,
    tour: activeTour?.playing || undefined,
    tourStep: activeTour?.playing ? activeTour.stepIndex : undefined,
    halbachLinear: halbach ? halbach.halbachLayout === 'linear' : undefined,
    experiment: boot.experiment,
    // The challenge on screen, so a link reopens it.
    challenge: currentChallengeId() ?? undefined,
    setpoints,
    // The wired netlist (an example id while it is unedited), else none.
    circuit: v?.session?.circuitShare?.() ?? undefined,
    // The twin's calibration profile, if one is in use.
    twinProfile: v?.session?.twin?.profileText ?? undefined
  };
  return sanitizeFields(raw, true);
}

/** @deprecated v1 field names; kept for callers of the old capture. */
export function captureLabState(): Partial<LabHashState> {
  const c = captureShareConfig();
  const setpoints = c.setpoints ?? {};
  const pulseMax = DEVICE_SETPOINTS.find((s) => s.id === 'pulseCoilCharge')?.max;
  const pulseV = setpoints.pulseCoilCharge;
  return {
    mode: c.mode ?? undefined,
    layout: c.layout ?? undefined,
    heronLayout: c.heronLayout,
    drive: c.drive ?? undefined,
    field: c.field ?? undefined,
    bmult: c.bmult ?? undefined,
    classroom: c.classroom ?? false,
    hi: c.highlight ?? undefined,
    step: c.tourStep ?? undefined,
    tour: c.tour ?? false,
    renderer: window.currentRenderer ?? undefined,
    // v1 `pcap` is a charge fraction; only a pinned target is shareable.
    pulseCoilCharge: pulseMax && pulseV != null ? Math.max(0, Math.min(1, pulseV / pulseMax)) : undefined,
    halbachSegments: setpoints.halbachSegments,
    lorentzFieldT: setpoints.lorentzField,
    halbachLinear: c.halbachLinear
  };
}

/** Put `fields` in the address bar as `#lab2=` (no reload); returns the hash. */
export async function writeShareHash(fields: Partial<LabConfig>): Promise<string> {
  const hash = await encodeShareHash(fields);
  primeShareHash(hash, fields);
  replacePageHash(hash);
  return hash;
}

/**
 * Tours keep the address bar on the step they are showing, so a copied URL
 * reopens there.
 */
export async function syncTourShareHash(patch: Partial<LabConfig>): Promise<void> {
  await writeShareHash({ ...captureShareConfig(), ...patch });
}

/** Build a `#lab2=` link for the running lab, copy it, and return it. */
export async function shareLabLink(): Promise<string> {
  const hash = await writeShareHash(captureShareConfig());
  const url = `${pageUrlWithoutHash()}${hash}`;
  if (navigator.clipboard?.writeText) {
    navigator.clipboard.writeText(url).catch(() => {});
  }
  return url;
}
