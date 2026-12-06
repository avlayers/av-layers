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
