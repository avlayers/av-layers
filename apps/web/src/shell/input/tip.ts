/** The word of a sign, or the text of a long press. It is not part of the state, so it is outside of the drawn tree. */
import { isDarkPage } from '../../core/state.ts';

/** Distance from the element, and least room above it, px. */
const GAP = 8;
const ROOM = 48;
type Place = { readonly x: number; readonly y: number; readonly isBelow?: boolean };
let tip: HTMLElement | null = null;
/** What the text is about, with the text that it had. */
let about: { readonly el: HTMLElement; readonly hold: string | undefined } | null = null;

function makeTip(): HTMLElement {
  const el = Object.assign(document.createElement('div'), { className: 'callout tip', role: 'tooltip' });
  document.body.append(el);
  return el;
}
/** Above the element, and above the whole head of a pane, whose name it would cover. Below what is at the top of the screen. */
function beside(el: Element): Place {
  const { left, width } = el.getBoundingClientRect();
  const { top, bottom } = (el.closest('.head') ?? el).getBoundingClientRect();
  const isBelow = top < ROOM;
  return { x: left + width / 2, y: isBelow ? bottom + GAP : top - GAP, isBelow };
}
export function showTip(text: string, el: HTMLElement, at: Place = beside(el)): void {
  tip ??= makeTip();
  about = { el, hold: el.dataset['hold'] };
  tip.textContent = text;
  tip.dataset['look'] = isDarkPage() ? 'dark' : 'light';
  tip.toggleAttribute('data-below', at.isBelow ?? false);
  tip.hidden = false;
  tip.style.setProperty('--x', `${at.x}px`);
  tip.style.setProperty('--y', `${at.y}px`);
}
export function hideTip(): void {
  about = null;
  if (tip) tip.hidden = true;
}
/** Runs after every draw: a text goes with what it is about. */
export function keepTip(): void {
  if (about && (!about.el.isConnected || about.el.dataset['hold'] !== about.hold)) hideTip();
}
