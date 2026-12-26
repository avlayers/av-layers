/** The text of a long press. It is not part of the state, so it is outside of the drawn tree. */
import { isDarkPage } from '../../core/state.ts';

/** Distance above the element, px. */
const OVER = 8;
type Place = { readonly x: number; readonly y: number };
let tip: HTMLElement | null = null;

function makeTip(): HTMLElement {
  const el = Object.assign(document.createElement('div'), { className: 'callout tip', role: 'tooltip' });
  document.body.append(el);
  return el;
}
function above(el: Element): Place {
  const { left, width, top } = el.getBoundingClientRect();
  return { x: left + width / 2, y: top - OVER };
}
export function showTip(text: string, at: Element | Place): void {
  tip ??= makeTip();
  tip.textContent = text;
  tip.dataset['look'] = isDarkPage() ? 'dark' : 'light';
  tip.hidden = false;
  const { x, y } = at instanceof Element ? above(at) : at;
  tip.style.setProperty('--x', `${x}px`);
  tip.style.setProperty('--y', `${y}px`);
}
export function hideTip(): void {
  if (tip) tip.hidden = true;
}
