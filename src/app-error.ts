/**
 * Tell the user about a failure the code has already caught but cannot recover from.
 *
 * The inline error boundary in index.html (#281) turns uncaught errors,
 * unhandled rejections and failed chunk loads into a visible message with a
 * Reload button. A path that *handles* its rejection (`.catch(…)`) would
 * otherwise hide it from that boundary and leave a half-started page that says
 * nothing — so boot, share-link and hardware code report through here instead
 * of swallowing: the console line stays, the person also gets a message.
 *
 * A no-op where the boundary is absent (unit tests, embed hosts, workers).
 */
export function reportAppError(where: string, err: unknown, opts: { fatal?: boolean } = {}): void {
  console.error(`[${where}]`, err);
  if (typeof window === 'undefined') return;
  const e = err instanceof Error ? err : new Error(`${where}: ${String(err)}`);
  window.segErrorBoundary?.report('error', e, opts);
}
