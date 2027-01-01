/**
 * Hit-test visible actions at the centre and the four extremes of a 44 px target.
 * Chromium tests a CSS pixel starting at the given coordinate. Sample the first
 * and last pixel, so adjacent 44 px buttons can meet without sharing a pixel.
 */
function missedTargets(): string[] {
  const selector = 'button, summary, [role="button"], a[href], .launches-shell :is(input, select, [role="slider"])';
  const exempt = '.maplibregl-ctrl, .sr-only, [inert], details:not(.pop) > summary';
  const name = (el: Element) => el.id ? `#${el.id}` : `${el.tagName.toLowerCase()}.${[...el.classList].join('.')}[${el.getAttribute('aria-label') ?? el.textContent?.trim().slice(0, 20)}]`;
  const modal = document.querySelector('[aria-modal="true"]:not([hidden])');
  const probes = [['centre', 0, 0], ['left', -22, 0], ['right', 21, 0], ['up', 0, -22], ['down', 0, 21]] as const;
  const misses: string[] = [];
  for (const control of document.querySelectorAll<HTMLElement>(selector)) {
    if (modal && !modal.contains(control) && !control.closest('.toasts')) continue;
    const box = control.getBoundingClientRect();
    if (box.width <= 2 || box.height <= 2 || control.closest(exempt)
      || !control.checkVisibility({ visibilityProperty: true, opacityProperty: true })
      || (control.tagName === 'A' && getComputedStyle(control).display === 'inline')) continue;
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    // Only allow clipping if the user can actually scroll that pixel into view.
    const offScroll = (px: number, py: number) => {
      for (let sc = control.parentElement; sc; sc = sc.parentElement) {
        const s = getComputedStyle(sc), r = sc.getBoundingClientRect();
        if (/(auto|scroll)/.test(s.overflowY) && ((py < r.top && sc.scrollTop > 0) || (py >= r.bottom && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1))) return true;
        if (/(auto|scroll)/.test(s.overflowX) && ((px < r.left && sc.scrollLeft > 0) || (px >= r.right && sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 1))) return true;
      }
      return false;
    };
    for (const [edge, dx, dy] of probes) {
      const px = x + dx, py = y + dy;
      if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight) continue;
      const hit = document.elementFromPoint(px, py);
      if (control.contains(hit) || offScroll(px, py)) continue;
      const pop = hit?.closest('details[open] > .pop-body');
      if (pop && !pop.contains(control)) continue;
      misses.push(`${name(control)} ${edge} → ${hit ? name(hit.closest(selector) ?? hit) : 'nothing'}`);
    }
  }
  return misses;
}
/** `missedTargets` as page source; tsx wraps inner functions in `__name`, which the page lacks. */
export const MISSED_TARGETS = `(() => { const __name = f => f; return (${missedTargets})(); })()`;
