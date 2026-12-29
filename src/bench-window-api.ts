/**
 * Bench / layout window API used by index.html controls and agents:
 * `setMode`, SEG + Heron layout presets, the lab field-bus toggle, and the
 * per-bench classroom toggles (transformer leakage, Hall carrier, Lorentz B).
 *
 * Split from main.ts for the 700-line gate. Importing this module assigns the
 * `window.*` names (nothing else assigns them); main.ts calls the exported
 * `wire*` helpers once the renderer has booted.
 */

import { getDevicePlugin, getPluginDeviceIds } from './devices/device-registry';
import { showSetpointPanel, paintFocusedSetpoints } from './setpoint-sliders';
import { telemetryHub } from './telemetry-hub';
import { deviceLabel } from './telemetry/telemetry-fields';
import { HERON_LAYOUT_DESCRIPTIONS, getHeronLayout } from './heron-layout';
import { setTransformerLeakage } from './devices/quanta/transformer.js';
import { setHallCarrierType } from './devices/quanta/hall-effect.js';
import { setLorentzFieldT, LORENTZ } from './devices/quanta/lorentz-sled.js';
import { reportAppError } from './app-error';
import { syncFieldCouplingDisclaimer } from './renderers/shared/field-network';

const SEG_LAYOUT_DESCRIPTIONS: Record<string, string> = {
  searl: 'Searl documented configuration: 10 / 25 / 35 rollers on three rings, each with four layers. Sizes are derived from the counts and an assumed 3 mm gap; they are not measurements of a prototype.',
  roschin: 'Roschin–Godin one-ring converter: about 1 m stator, 1 mm air gap, 1 T magnets wrapped in 0.8 mm copper foil and no layers (their paper). The 12 rollers are our reading: the paper gives no count.',
  legacy: 'Legacy 8 / 12 / 16 layout at 2.5 / 4.0 / 5.5 radii — retained for regression comparison.'
};

/**
 * The three places that name the view — canvas corner, footer, mode buttons —
 * from one source (#280 V4: they used to disagree on a default boot, where the
 * scene is the overview but "SEG" was highlighted and printed).
 */
export function syncModeChrome(view: string): void {
  const label = view === 'overview' ? 'Multi-Device Overview' : deviceLabel(view);
  const corner = document.getElementById('modeLabel');
  if (corner) corner.textContent = view === 'overview' ? 'Overview' : label;
  const footer = document.getElementById('modeFooter');
  if (footer) footer.textContent = label;
  document.querySelectorAll('.mode-btn').forEach((btn) => {
    btn.classList.toggle('active', btn.id === `btn-${view}`);
  });
}

window.setMode = (mode: string): void => {
  if (window.multiVisualizer) window.multiVisualizer.onModeChange?.(mode);

  document.body.classList.toggle('overview-mode', mode === 'overview');

  const info = document.getElementById('info');
  const description = getDevicePlugin(mode)?.description;
  if (info && description) info.textContent = description;

  syncModeChrome(mode);

  for (const id of getPluginDeviceIds()) {
    const panelId = getDevicePlugin(id)?.controlsPanelId;
    const panel = panelId ? document.getElementById(panelId) : null;
    if (panel) panel.style.display = id === mode ? 'block' : 'none';
  }
  showSetpointPanel(mode);
  syncFieldCouplingUI();
};

/**
 * Reflect the lab field bus in the device panels (ADR-0011). Under coupling the
 * B slider becomes a *display*: it still shows the live number, but the plant is
 * taking B from the source device, so leaving it editable would be a lie.
 */
function syncFieldCouplingUI(): void {
  const net = window.multiVisualizer?.fieldNetwork ?? null;
  const snap = net?.getSnapshot?.() ?? null;
  const coupled = !!(snap?.couplingEnabled ?? net?.couplingEnabled);

  // `coupled` is authoritative and synchronous; a cached link still reads
  // active until the next frame's FieldNetwork.update(), so never present a
  // destination as coupled once the bus itself is off.
  const sledLink = net?.getLinkForDestination?.('lorentz-sled') ?? null;
  const sledActive = coupled && !!sledLink?.active;
  const slider = document.getElementById('lorentzFieldSlider') as HTMLInputElement | null;
  const readout = document.getElementById('lorentzFieldValue');
  const sledSource = document.getElementById('lorentzFieldSource');
  if (slider) {
    slider.disabled = sledActive;
    slider.title = sledActive
      ? 'Coupled to mhd — turn field coupling off to set B locally'
      : '';
    if (sledActive && sledLink) slider.value = sledLink.appliedT.toFixed(2);
  }
  if (readout && sledActive && sledLink) {
    readout.textContent = `${sledLink.appliedT.toFixed(2)} T`;
  }
  if (sledSource) {
    sledSource.textContent = sledActive && sledLink
      ? `Source: ${sledLink.from} (simulated, not metrology)${sledLink.clamped ? ' · clamped' : ''}`
      : 'Source: local bench slider';
    sledSource.dataset.coupled = sledActive ? 'true' : 'false';
  }

  const hallLink = net?.getLinkForDestination?.('hall') ?? null;
  const hallActive = coupled && !!hallLink?.active;
  const hallSource = document.getElementById('hallFieldSource');
  if (hallSource) {
    hallSource.textContent = hallActive && hallLink
      ? `B source: ${hallLink.from} · ${hallLink.appliedT.toFixed(3)} T (simulated, not metrology)`
        + `${hallLink.clamped ? ' · clamped' : ''}`
      : 'B source: local drive control';
    hallSource.dataset.coupled = hallActive ? 'true' : 'false';
  }

  document.body.classList.toggle('field-coupled', coupled);
  if (snap) syncFieldCouplingDisclaimer(coupled, snap);
}

window.syncFieldCouplingUI = syncFieldCouplingUI;

/**
 * Wire the operator-panel field-coupling checkbox and keep the coupled B
 * readouts live. Repainted off the hub at ~4 Hz — the same "hub publishes,
 * panel paints" path the operator panel uses, not a second animation loop.
 */
export function wireFieldCouplingControls(): void {
  const toggle = document.getElementById('fieldCouplingToggle') as HTMLInputElement | null;
  if (toggle) {
    toggle.checked = !!window.multiVisualizer?.fieldNetwork?.couplingEnabled;
    toggle.addEventListener('change', (e) => {
      window.setFieldCoupling?.((e.target as HTMLInputElement).checked);
    });
  }
  let lastPaintMs = 0;
  telemetryHub.subscribe(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastPaintMs < 250) return;
    lastPaintMs = now;
    syncFieldCouplingUI();
  }, { immediate: false });
  syncFieldCouplingUI();
}

/**
 * Keep the generated setpoint sliders honest about the plant (a released Halbach
 * N follows the drive sweep, a coupled Lorentz B follows the bus). Same "hub
 * publishes, panel paints" path as the coupling readouts, ~4 Hz.
 */
export function wireSetpointRepaint(): void {
  let lastPaintMs = 0;
  telemetryHub.subscribe(() => {
    const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
    if (now - lastPaintMs < 250) return;
    lastPaintMs = now;
    paintFocusedSetpoints(window.multiVisualizer?.currentView ?? 'overview');
  }, { immediate: false });
  showSetpointPanel(window.multiVisualizer?.currentView ?? 'overview');
}

/**
 * Lab field bus toggle (ADR-0011). Off (the default) leaves every device on its
 * own local B; on, Hall and the rail sled follow clamped source estimates.
 */
window.setFieldCoupling = (enabled: boolean): void => {
  const net = window.multiVisualizer?.fieldNetwork;
  net?.setCouplingEnabled?.(!!enabled);
  const toggle = document.getElementById('fieldCouplingToggle') as HTMLInputElement | null;
  if (toggle) toggle.checked = !!enabled;
  syncFieldCouplingUI();
};

/** Classroom toggle: ideal high-k vs leakage coupling on the transformer demo. */
window.setTransformerLeakage = (enabled: boolean): void => {
  const phys = window.multiVisualizer?.devices?.transformer?.physicsState;
  if (phys) setTransformerLeakage(phys, !!enabled);
  document.querySelectorAll<HTMLElement>('[data-transformer-leakage]').forEach((btn) => {
    btn.classList.toggle('active', String(enabled) === btn.dataset.transformerLeakage);
  });
};

/** Classroom toggle: semiconductor vs. metal carrier density on the Hall-effect bench. */
window.setHallCarrierType = (carrier: 'semiconductor' | 'metal'): void => {
  const phys = window.multiVisualizer?.devices?.hall?.physicsState;
  if (phys) setHallCarrierType(phys, carrier);
  document.querySelectorAll<HTMLElement>('[data-hall-carrier]').forEach((btn) => {
    btn.classList.toggle('active', carrier === btn.dataset.hallCarrier);
  });
};

/**
 * Bench-field slider (T) for the Lorentz rail sled. B is a local bench
 * parameter by default; under `?fieldCoupling=1` the FieldNetwork drives it
 * from `mhd` instead and this call only records the local setpoint to restore
 * when coupling is switched back off (ADR-0011).
 */
window.setLorentzFieldT = (fieldT: number): void => {
  const t = Math.max(0, Math.min(LORENTZ.fieldTMax, Number(fieldT) || 0));
  const phys = window.multiVisualizer?.devices?.['lorentz-sled']?.physicsState;
  const coupled = !!window.multiVisualizer?.fieldNetwork?.getLinkForDestination?.('lorentz-sled')?.active;
  if (phys) setLorentzFieldT(phys, t, { coupled });
  if (coupled) {
    syncFieldCouplingUI();
    return;
  }
  // The render loop pushes physicsState.lorentzFieldT into the C++ plant each
  // frame when ?wasmPhysics=1, so there is no separate bridge call here.
  const readout = document.getElementById('lorentzFieldValue');
  if (readout) readout.textContent = `${t.toFixed(2)} T`;
  const slider = document.getElementById('lorentzFieldSlider') as HTMLInputElement | null;
  if (slider && slider.value !== String(t)) slider.value = String(t);
};

function syncSEGLayoutUI(): void {
  const v = window.multiVisualizer;
  const buttons = document.querySelectorAll<HTMLElement>('[data-seg-layout]');
  const infoEl = document.getElementById('seg-layout-info');
  if (!v || typeof v.getSEGLayoutPreset !== 'function') return;

  const preset = v.getSEGLayoutPreset();
  buttons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.segLayout === preset);
  });

  const layout = v.segLayout;
  if (infoEl) {
    if (layout) {
      infoEl.textContent = `${layout.name} — ${layout.totalRollers} active rollers, ${layout.ringCount} ring(s)`;
    } else {
      infoEl.textContent = SEG_LAYOUT_DESCRIPTIONS[preset] || '';
    }
  }

  if (v.currentView === 'seg') {
    const info = document.getElementById('info');
    if (info) info.textContent = SEG_LAYOUT_DESCRIPTIONS[preset] || info.textContent;
    // Ring layers, masses and the hover card: a chunk of their own, on first SEG focus.
    import('./seg-ring-panel')
      .then((m) => m.showSegRingPanel())
      .catch((err: unknown) => reportAppError('seg-rings', err));
  }
}

window.setSEGLayout = async (preset: string): Promise<void> => {
  const v = window.multiVisualizer;
  if (!v?.setSEGLayoutPreset) {
    console.warn('[main] Layout switching requires multi-device visualizer');
    return;
  }
  await v.setSEGLayoutPreset(preset);
  syncSEGLayoutUI();
};

window.setSegFrameLevel = (level: string): void => {
  const v = window.multiVisualizer;
  if (v?.setSegFrameLevel) {
    v.setSegFrameLevel(level);
  } else if (v) {
    v.segFrameLevel = level;
  }
  console.log(`[main] SEG frame level → ${level}`);
};

window.setLightingLook = (look: string): void => {
  const v = window.multiVisualizer;
  if (v?.setLightingLook) {
    v.setLightingLook(look);
  }
  console.log(`[main] Lighting look → ${look}`);
};

window.syncSEGLayoutUI = syncSEGLayoutUI;

export function syncLayoutPanelsVisibility(): void {
  const view = window.multiVisualizer?.currentView || 'overview';
  // `<bench id>-layout-section`: the preset pickers of the benches that have one.
  document.querySelectorAll<HTMLElement>('[id$="-layout-section"]').forEach((section) => {
    section.style.display = section.id === `${view}-layout-section` ? '' : 'none';
  });
}

window.syncLayoutPanelsVisibility = syncLayoutPanelsVisibility;

function syncHeronLayoutUI(): void {
  const v = window.multiVisualizer;
  const buttons = document.querySelectorAll<HTMLElement>('[data-heron-layout]');
  const infoEl = document.getElementById('heron-layout-info');
  if (!v || typeof v.getHeronLayoutPreset !== 'function') return;

  const preset = v.getHeronLayoutPreset();
  buttons.forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.heronLayout === preset);
  });

  const layout = v.heronLayout || getHeronLayout(preset);
  if (infoEl) {
    const ps = v.devices?.heron?.physicsState as
      | { heronHead: number; heronFlowRateLmin: number; heronPressureKPa: number }
      | undefined;
    if (ps && v.currentView === 'heron') {
      infoEl.textContent = [
        layout.name,
        HERON_LAYOUT_DESCRIPTIONS[preset] || '',
        `L=${layout.pipeLengthM} m · D=${(layout.pipeDiameterM * 1000).toFixed(0)} mm`,
        `Head ${ps.heronHead.toFixed(2)}/${layout.headMaxM} m · Q ${ps.heronFlowRateLmin.toFixed(1)} L/min · P ${ps.heronPressureKPa.toFixed(1)} kPa`
      ].filter(Boolean).join(' — ');
    } else {
      infoEl.textContent = `${layout.name} — ${HERON_LAYOUT_DESCRIPTIONS[preset] || ''}`;
    }
  }

  if (v.currentView === 'heron') {
    const info = document.getElementById('info');
    if (info) info.textContent = HERON_LAYOUT_DESCRIPTIONS[preset] || info.textContent;
  }
}

window.setHeronLayout = async (preset: string): Promise<void> => {
  const v = window.multiVisualizer;
  if (!v?.setHeronLayoutPreset) {
    console.warn('[main] Heron layout switching requires multi-device visualizer');
    return;
  }
  await v.setHeronLayoutPreset(preset);
  syncHeronLayoutUI();
};

window.syncHeronLayoutUI = syncHeronLayoutUI;

export function wireHeronLayoutControls(): void {
  document.querySelectorAll<HTMLElement>('[data-heron-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.setHeronLayout?.(btn.dataset.heronLayout ?? '');
    });
  });
  syncHeronLayoutUI();
}

export function wireSEGLayoutControls(): void {
  document.querySelectorAll<HTMLElement>('[data-seg-layout]').forEach((btn) => {
    btn.addEventListener('click', () => {
      window.setSEGLayout?.(btn.dataset.segLayout ?? '');
    });
  });
  syncSEGLayoutUI();
}
