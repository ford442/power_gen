/** Element helper shared by the link's controls and panel. */
export function h<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  props: Partial<HTMLElementTagNameMap[K]> = {},
  ...children: (Node | string)[]
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  Object.assign(node, props);
  node.append(...children);
  return node;
}

export function button(text: string, onClick: () => void, title = ''): HTMLButtonElement {
  const b = h('button', { type: 'button', className: 'mobility-btn', textContent: text, title });
  b.addEventListener('click', onClick);
  return b;
}

/** Write only what changed: a repaint four times a second must not disturb a selection or a screen reader. */
export function setText(el: Element, text: string): void {
  if (el.textContent !== text) el.textContent = text;
}

export function setAttr(el: Element, name: string, value: string): void {
  if (el.getAttribute(name) !== value) el.setAttribute(name, value);
}

/** "08:30" from 8.5. */
export function clockText(hour: number): string {
  const m = Math.floor((((hour % 24) + 24) % 24) * 60);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}
