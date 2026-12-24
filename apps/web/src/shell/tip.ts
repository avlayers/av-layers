/** The name of a sign, beside the finger that holds it. Outside of the drawn tree, because it belongs to the finger and not to the state. */
const ROOM = 6;
const WIDEST = 260;
let tip: HTMLElement | null = null;
export function showTip(words: string, at: Element | { readonly x: number; readonly y: number }): void {
  tip ??= document.body.appendChild(
    Object.assign(document.createElement('div'), { className: 'tip', role: 'tooltip' })
  );
  const box = at instanceof Element ? at.getBoundingClientRect() : null;
  const x = box ? box.left + box.width / 2 : (at as { x: number }).x;
  const y = box ? box.top - 8 : (at as { y: number }).y;
  tip.textContent = words;
  tip.hidden = false;
  const half = Math.min(WIDEST, tip.offsetWidth) / 2 + ROOM;
  tip.style.setProperty('--x', `${Math.max(half, Math.min(innerWidth - half, x))}px`);
  tip.style.setProperty('--y', `${Math.max(tip.offsetHeight + ROOM, y)}px`);
}
export function hideTip(): void {
  if (tip) tip.hidden = true;
}
