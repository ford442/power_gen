/**
 * Headless WASM SEG run → telemetry CSV rows (same schema as live hub).
 */

import { SEGSim } from './sim';
import { rowFromWasmSeg, rowsToCsv, TELEMETRY_CSV_COLUMNS, type TelemetryCsvRow } from '../telemetry/telemetry-schema';
import { segCorona, segFieldGain } from '../physics/seg-roller-plant';
import { SEG_SPEC } from '../seg-operator-state';
import type { OfflineWorkerResponse } from '../workers/wasm-offline-worker';

export interface OfflineSegExportOpts {
  durationSec?: number;
  sampleHz?: number;
  drive?: number;
  loadTorque?: number;
  loadOhm?: number;
  fieldStrength?: number;
  onProgress?: (fraction: number) => void;
}

export interface OfflineSegExportResult {
  rows: TelemetryCsvRow[];
  csv: string;
  durationSec: number;
  columns: typeof TELEMETRY_CSV_COLUMNS;
}

export async function runOfflineSegExport(opts: OfflineSegExportOpts = {}): Promise<OfflineSegExportResult> {
  const {
    durationSec = 10,
    sampleHz = 10,
    drive = 0.5,
    loadTorque = 0,
    loadOhm = 100,
    fieldStrength = 0.5,
    onProgress
  } = opts;

  const sim = await SEGSim.create();
  if (!sim.wasmAvailable) {
    throw new Error('WASM sim_core not available — run npm run wasm:build');
  }

  sim.setMode(0);
  sim.setDrive(drive);
  sim.setSegInputs(fieldStrength, loadOhm);
  sim.seedParticles(1000);

  const physicsDt = 1 / 60;
  const sampleDt = 1 / sampleHz;
  let simTime = 0;
  let accum = 0;
  let frameId = 0;
  const rows: TelemetryCsvRow[] = [];
  const maxSteps = Math.ceil(durationSec * 60) + 2;
  let steps = 0;

  while (simTime < durationSec && steps < maxSteps) {
    const res = sim.step(physicsDt, loadTorque);
    sim.stepParticles(physicsDt);
    simTime += physicsDt;
    accum += physicsDt;
    steps++;

    while (accum >= sampleDt && simTime <= durationSec + 1e-3) {
      accum -= sampleDt;
      frameId++;
      const tSample = simTime - accum;
      const segOmega = res.energyLevel ?? 0;
      const corona = segCorona(segOmega) * segFieldGain(fieldStrength);

      rows.push(rowFromWasmSeg({
        simTimeS: tSample,
        frameId,
        segOmega,
        powerW: res.powerW,
        energyDensityJm3: res.energyDensityJm3,
        drive,
        fieldStrength,
        loadOhm,
        corona,
        B_SURFACE_T: SEG_SPEC.B_SURFACE_T
      }));
    }

    onProgress?.(Math.min(1, simTime / durationSec));
  }

  return { rows, csv: rowsToCsv(rows), durationSec, columns: TELEMETRY_CSV_COLUMNS };
}

/**
 * Run export in a Web Worker when available.
 */
export function runOfflineSegExportInWorker(opts: OfflineSegExportOpts = {}): Promise<OfflineSegExportResult> {
  return new Promise((resolve, reject) => {
    const worker = new Worker(
      new URL('../workers/wasm-offline-worker.ts', import.meta.url),
      { type: 'module' }
    );
    worker.onmessage = (e: MessageEvent<OfflineWorkerResponse>) => {
      worker.terminate();
      const msg = e.data;
      if (msg?.ok && !('kind' in msg)) resolve(msg);
      else reject(new Error(msg && !msg.ok ? msg.error : 'Worker failed'));
    };
    worker.onerror = (err: ErrorEvent) => {
      worker.terminate();
      reject(err);
    };
    worker.postMessage(opts);
  });
}
