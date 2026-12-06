import { reportAppError } from '../app-error';

/**
 * Resize / rotation / DPR events arrive in bursts (a window drag fires dozens),
 * and `_syncCanvasSize` is async and rebuilds the depth + post targets. Fired
 * bare, calls overlapped — two rebuilds racing over one texture — and a failure
 * was an unhandled rejection. This runs one at a time, always finishes on the
 * latest size (a call during a run schedules exactly one more), and reports a
 * failure instead of dropping it (#281).
 */
const canvasSync = new WeakMap<object, { running: boolean; again: boolean }>();
export function requestCanvasSync(host: { _syncCanvasSize(): Promise<void> }): void {
  let st = canvasSync.get(host);
  if (!st) canvasSync.set(host, (st = { running: false, again: false }));
  if (st.running) {
    st.again = true;
    return;
  }
  st.running = true;
  const state = st;
  (async () => {
    do {
      state.again = false;
      await host._syncCanvasSize();
    } while (state.again);
  })()
    .catch((err: unknown) => reportAppError('canvas-resize', err))
    .finally(() => { state.running = false; });
}
