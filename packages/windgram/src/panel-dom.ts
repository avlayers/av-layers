// Element factory and stylesheet shared by the point panels.

import './styles/windgram-panel.css';

/** Creates an element with an optional class and text. */
export function elementFactory(owner: Document) {
  return <K extends keyof HTMLElementTagNameMap>(tag: K, className?: string, text?: string): HTMLElementTagNameMap[K] => {
    const el = owner.createElement(tag);
    if (className) el.className = className;
    if (text !== undefined) el.textContent = text;
    return el;
  };
}

/** The height switch appears with a clipped top and stays available for the return to soaring height. */
export function heightSwitch(host: HTMLElement, redraw: () => void) {
  const button = elementFactory(host.ownerDocument)('button', 'wg-view-btn wg-height', '↕');
  button.type = 'button';
  button.title = button.ariaLabel = 'Full height';
  let full = false;
  button.ariaPressed = 'false';
  button.hidden = true;
  button.onclick = () => {
    const left = host.scrollLeft;
    full = !full;
    button.ariaPressed = String(full);
    redraw();
    host.scrollLeft = left;
  };
  return {
    button,
    get range(): 'full' | 'soaring' { return full ? 'full' : 'soaring'; },
    sync() { button.hidden = host.inert || (!full && !host.querySelector('[data-cloud-overflow]')); },
  };
}
