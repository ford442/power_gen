/**
 * LabConfig extras that only matter once the lab is running (#224) — a lazy
 * chunk main.ts imports after boot, so the entry stays flat:
 *
 *   - the Experiments button (#224 §3, docs/EXPERIMENTS.md);
 *   - the Circuit button (#256, docs/CIRCUIT.md);
 *   - the Challenges button (docs/CHALLENGES.md);
 *   - the classroom: student listener on `BroadcastChannel('seg-lab')`, the
 *     `?embed=1` postMessage endpoint and the `?teacher=1` console
 *     (src/embed/, docs/EMBED.md).
 */
import { startClassroom } from '../embed/classroom';
import { withLoadingNotice } from '../lab-notice';

/** "Experiments" beside the Analysis button in the Telemetry Export row. */
function installExperimentsButton(): void {
  if (document.getElementById('experimentsOpenBtn')) return;
  const row = document.getElementById('telemetryBenchExportBtn')?.parentElement;
  if (!row) return;
  const btn = Object.assign(document.createElement('button'), {
    type: 'button',
    id: 'experimentsOpenBtn',
    className: 'ctrl-btn',
    textContent: 'Experiments',
    title: 'Scripted experiments and sweeps (simulated, not metrology)',
    onclick: () => { void withLoadingNotice('the experiments panel', async () => window.lab?.openExperiment()); }
  });
  btn.style.fontSize = '0.7rem';
  btn.setAttribute('aria-haspopup', 'dialog');
  row.append(btn);
}

/** "Circuit" beside Experiments: the Circuit Lab wiring view (#256, docs/CIRCUIT.md). */
function installCircuitButton(): void {
  if (document.getElementById('circuitOpenBtn')) return;
  const row = document.getElementById('telemetryBenchExportBtn')?.parentElement;
  if (!row) return;
  const btn = Object.assign(document.createElement('button'), {
    type: 'button',
    id: 'circuitOpenBtn',
    className: 'ctrl-btn',
    textContent: 'Circuit',
    title: 'Circuit Lab: wire a bench port to R, C, L, diodes and switches (C++ solver; simulated, not metrology)',
    onclick: () => { void withLoadingNotice('the Circuit Lab', async () => window.lab?.openCircuit()); }
  });
  btn.style.fontSize = '0.7rem';
  btn.setAttribute('aria-haspopup', 'dialog');
  row.append(btn);
}

/** "Challenges" beside Experiments: a goal to meet on a bench (docs/CHALLENGES.md). */
function installChallengesButton(): void {
  if (document.getElementById('challengesOpenBtn')) return;
  const row = document.getElementById('telemetryBenchExportBtn')?.parentElement;
  if (!row) return;
  const btn = Object.assign(document.createElement('button'), {
    type: 'button',
    id: 'challengesOpenBtn',
    className: 'ctrl-btn',
    textContent: 'Challenges',
    title: 'Set a bench to meet a goal, predicting the result first (simulated, not metrology)',
    onclick: () => { void withLoadingNotice('the challenges', async () => window.lab?.openChallenges()); }
  });
  btn.style.fontSize = '0.7rem';
  btn.setAttribute('aria-haspopup', 'dialog');
  row.append(btn);
}

let started = false;

export async function startLabPostBoot(): Promise<void> {
  if (started) return;
  started = true;
  installExperimentsButton();
  installCircuitButton();
  installChallengesButton();
  await startClassroom();
}
