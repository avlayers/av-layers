/**
 * Controls whose 44 px target misses: `elementFromPoint` 21.5 px from the centre on each axis must hit the
 * control (its `::before` counts) or a neighbour in a `[role=group]`, `aside` or `section` holding both, and the
 * centre must not fall to another control's pad. Probes off screen or on an open popover, and controls under another layer, pass.
 * Exempt: MapLibre's controls, inline disclosures and text links, and the Windgram key at the foot of its scroll box.
 */
function missedTargets(): string[] {
  const CONTROL = 'button, summary, [role="button"], a[href], .launches-shell :is(input, select, [role="slider"])';
  const NEIGHBOUR = `${CONTROL}, [role="slider"]`;
  const EXEMPT = '.maplibregl-ctrl, .sr-only, details:not(.pop) > summary, .av-windgram-key-btn';
  const controls = [...document.querySelectorAll<HTMLElement>(CONTROL)].filter(control => {
    const box = control.getBoundingClientRect();
    return box.width > 2 && box.height > 2 && control.checkVisibility({ visibilityProperty: true, opacityProperty: true }) && !control.closest(EXEMPT)
      && !(control.tagName === 'A' && getComputedStyle(control).display === 'inline');
  });
  const name = (control: Element) => control.id ? `#${control.id}` : `${control.tagName.toLowerCase()}.${[...control.classList].join('.')}[${control.getAttribute('aria-label') ?? control.textContent?.trim().slice(0, 20)}]`;
  // A neighbour counts when one set holds both.
  const GROUP = '[role="group"], aside, section';
  return controls.flatMap(control => {
    const box = control.getBoundingClientRect(), x = box.left + box.width / 2, y = box.top + box.height / 2;
    const top = document.elementFromPoint(x, y);
    if (!control.contains(top)) {
      // A control whose pad alone reaches the centre takes its taps; a control or layer over the box covers it.
      const other = top?.closest(NEIGHBOUR), at = other?.getBoundingClientRect();
      const apart = at && (at.right <= box.left || at.left >= box.right || at.bottom <= box.top || at.top >= box.bottom);
      return other && apart ? [`${name(control)} centre taken by ${name(other)}`] : [];
    }
    const offScroll = (px: number, py: number) => {
      for (let sc = control.parentElement; sc; sc = sc.parentElement) {
        const s = getComputedStyle(sc), r = sc.getBoundingClientRect();
        if (/(auto|scroll)/.test(s.overflowY) && ((py < r.top && sc.scrollTop > 0) || (py >= r.bottom && sc.scrollTop + sc.clientHeight < sc.scrollHeight - 1))) return true;
        if (/(auto|scroll)/.test(s.overflowX) && ((px < r.left && sc.scrollLeft > 0) || (px >= r.right && sc.scrollLeft + sc.clientWidth < sc.scrollWidth - 1))) return true;
      }
      return false;
    };
    const misses = [[-21.5, 0], [21.5, 0], [0, -21.5], [0, 21.5]].filter(([dx, dy]) => {
      const px = x + dx!, py = y + dy!;
      if (px < 0 || py < 0 || px >= innerWidth || py >= innerHeight || offScroll(px, py)) return false;
      const hit = document.elementFromPoint(px, py);
      if (!hit || control.contains(hit)) return false;
      // An open popover over the probe covers it, and a summary's own popover sits beside it.
      const pop = hit.closest('details[open]');
      if (pop && (!pop.contains(control) || control.parentElement === pop)) return false;
      const other = hit.closest(NEIGHBOUR);
      for (let set = control.closest(GROUP); other && set; set = set.parentElement?.closest(GROUP) ?? null) if (set.contains(other)) return false;
      return true;
    });
    return misses.length ? [`${name(control)} ${Math.round(box.width)}×${Math.round(box.height)} ${misses.map(([dx, dy]) => dx ? (dx < 0 ? 'left' : 'right') : dy! < 0 ? 'up' : 'down').join(' ')}`] : [];
  });
}
/** `missedTargets` as page source; tsx wraps inner functions in `__name`, which the page lacks. */
export const MISSED_TARGETS = `(() => { const __name = f => f; return (${missedTargets})(); })()`;
