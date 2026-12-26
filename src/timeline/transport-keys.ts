/**
 * Transport shortcuts: Space play / pause, `.` step, `[` `]` slower / faster.
 *
 * Space is also how a focused button, slider or checkbox is pressed, so it is
 * only taken when nothing of that kind has the focus. The other keys are only
 * left alone while typing. Apart from the bar so Node can test the rules.
 */
export type TransportKey = 'toggle' | 'step' | 'slower' | 'faster';

/** Elements Space activates (or types into): the shortcut leaves them alone. */
export const SPACE_OWNERS = [
  'button', 'input', 'select', 'textarea', 'a[href]', 'summary', 'dialog', 'video', 'audio',
  '[contenteditable]:not([contenteditable="false"])',
  '[role="button"]', '[role="slider"]', '[role="checkbox"]', '[role="switch"]', '[role="radio"]',
  '[role="tab"]', '[role="menuitem"]', '[role="option"]', '[role="dialog"]'
].join(', ');

const TYPING = 'input:not([type="range"]):not([type="checkbox"]):not([type="radio"]):not([type="button"]), '
  + 'textarea, select, [contenteditable]:not([contenteditable="false"])';

interface KeyLike {
  key: string;
  repeat?: boolean;
  defaultPrevented?: boolean;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  target: unknown;
}

function within(target: unknown, selector: string): boolean {
  const el = target as { closest?: (s: string) => unknown } | null;
  return typeof el?.closest === 'function' && !!el.closest(selector);
}

/** What a keydown asks of the transport, or null to leave the event alone. */
export function transportKey(event: KeyLike): TransportKey | null {
  if (event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return null;
  if (event.key === ' ') {
    return event.repeat || within(event.target, SPACE_OWNERS) ? null : 'toggle';
  }
  const action = event.key === '.' ? 'step' : event.key === '[' ? 'slower' : event.key === ']' ? 'faster' : null;
  return action && !within(event.target, TYPING) ? action : null;
}
