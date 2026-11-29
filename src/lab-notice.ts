/**
 * One place for "tell the user" messages that used to be a console warning.
 *
 * A notice is a small dismissible strip pinned to the top of the canvas
 * (`#lab-notices`, `role="status"`, polite). It is for things the person did
 * that did not work as written — an unknown `?mode=`, a share link that would
 * not decode — and for a stage that is still starting. It is not a log: keep
 * the text to one sentence that says what happened and what the app did instead.
 *
 * Safe to call before the dashboard exists (the host is created on first use,
 * on `document.body`, and moved into `#canvas-wrapper` once that is there), and
 * a no-op in `?embed=1`, where the chrome is hidden anyway.
 */

export type LabNoticeKind = 'info' | 'warn' | 'error';

export interface LabNoticeHandle {
  /** Remove this notice (idempotent). */
  dismiss(): void;
  /** Replace the text in place. */
  update(text: string): void;
}

const HOST_ID = 'lab-notices';
const AUTO_DISMISS_MS: Record<LabNoticeKind, number> = { info: 8000, warn: 0, error: 0 };

function host(): HTMLElement | null {
  if (typeof document === 'undefined' || !document.body) return null;
  let el = document.getElementById(HOST_ID);
  if (!el) {
    el = document.createElement('div');
    el.id = HOST_ID;
    el.setAttribute('role', 'status');
    el.setAttribute('aria-live', 'polite');
  }
  const wrapper = document.getElementById('canvas-wrapper');
  const parent = wrapper ?? document.body;
  if (el.parentElement !== parent) parent.append(el);
  return el;
}

/**
 * Show a notice. `warn` / `error` stay until dismissed; `info` fades after
 * a few seconds unless `opts.sticky` is set (use `sticky` for "still loading").
 */
export function showLabNotice(
  text: string,
  kind: LabNoticeKind = 'warn',
  opts: { sticky?: boolean; id?: string } = {}
): LabNoticeHandle {
  const noop: LabNoticeHandle = { dismiss() {}, update() {} };
  if (typeof document === 'undefined' || document.documentElement?.hasAttribute('data-lab-embed')) return noop;
  const h = host();
  if (!h) return noop;

  if (opts.id) h.querySelector(`[data-notice-id="${CSS.escape(opts.id)}"]`)?.remove();

  const item = document.createElement('div');
  item.className = `lab-notice lab-notice-${kind}`;
  if (opts.id) item.dataset.noticeId = opts.id;
  const msg = document.createElement('span');
  msg.className = 'lab-notice-text';
  msg.textContent = text;
  const close = document.createElement('button');
  close.type = 'button';
  close.className = 'lab-notice-close';
  close.setAttribute('aria-label', 'Dismiss message');
  close.textContent = '×';
  item.append(msg, close);
  h.append(item);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const dismiss = (): void => {
    if (timer) clearTimeout(timer);
    item.remove();
  };
  close.addEventListener('click', dismiss);
  const ms = AUTO_DISMISS_MS[kind];
  if (!opts.sticky && ms > 0) timer = setTimeout(dismiss, ms);

  return {
    dismiss,
    update(next: string) {
      msg.textContent = next;
    }
  };
}

/** Remove every notice carrying `id` (e.g. when the thing it announced finished). */
export function clearLabNotice(id: string): void {
  if (typeof document === 'undefined') return;
  document.getElementById(HOST_ID)?.querySelectorAll(`[data-notice-id="${CSS.escape(id)}"]`).forEach((n) => n.remove());
}

/**
 * Run `task` (typically a lazy chunk's import + open) with the three states a
 * panel needs: a "Loading …" notice if it is still pending after `slowMs`, the
 * result on success, and an error notice on failure (#280 S3). A failed chunk
 * fetch is retried on the next call, so the message says to try again.
 */
export async function withLoadingNotice<T>(
  what: string,
  task: () => Promise<T>,
  opts: { slowMs?: number } = {}
): Promise<T | undefined> {
  const id = `load-${what}`;
  let pending = true;
  const timer = setTimeout(() => {
    if (pending) showLabNotice(`Loading ${what}…`, 'info', { id, sticky: true });
  }, opts.slowMs ?? 400);
  try {
    return await task();
  } catch (err) {
    console.warn(`[lab] ${what} failed to load`, err);
    pending = false;
    clearLabNotice(id);
    showLabNotice(`${what[0].toUpperCase()}${what.slice(1)} could not load. Check your connection and try again.`, 'error', { id });
    return undefined;
  } finally {
    pending = false;
    clearTimeout(timer);
    // Leave an error notice in place; drop only the "Loading" one.
    if (typeof document !== 'undefined') {
      document.querySelector(`#${HOST_ID} [data-notice-id="${CSS.escape(id)}"].lab-notice-info`)?.remove();
    }
  }
}
