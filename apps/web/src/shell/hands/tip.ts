/** The name of a sign, beside the finger that holds it. Outside of the drawn tree, because it belongs to the finger and not to the state. */
import { clamp } from '@av/sky/math';

const ROOM = 6;
const WIDEST = 260;
/** Above the sign, px. */
const OVER = 8;
type Place = { readonly x: number; readonly y: number };
let tip: HTMLElement | null = null;

function makeTip(): HTMLElement {
  const el = Object.assign(document.createElement('div'), { className: 'tip', role: 'tooltip' });
  document.body.append(el);
  return el;
}
function above(el: Element): Place {
  const { left, width, top } = el.getBoundingClientRect();
  return { x: left + width / 2, y: top - OVER };
}
export function showTip(words: string, at: Element | Place): void {
  tip ??= makeTip();
  tip.textContent = words;
  tip.hidden = false;
  const { x, y } = at instanceof Element ? above(at) : at;
  const half = Math.min(WIDEST, tip.offsetWidth) / 2 + ROOM;
  tip.style.setProperty('--x', `${clamp(x, half, innerWidth - half)}px`);
  tip.style.setProperty('--y', `${Math.max(tip.offsetHeight + ROOM, y)}px`);
}
export function hideTip(): void {
  if (tip) tip.hidden = true;
}
