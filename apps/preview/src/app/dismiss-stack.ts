/**
 * One stack of open layers, most recently opened on top: the popovers (`<details>` in `POPOVERS`) and the
 * layers views `register` (the sheets, the launch search, the open wind ladder). Escape closes the top one. A press
 * outside closes every registered layer it misses and the top popover; the click of a press that closed a
 * popover or a sheet (`modal`) is swallowed, so a map tap that closes one neither moves nor opens the point. Opening a popover
 * closes the popovers outside it, and a click on a `[data-dismiss]` control closes the popover holding it.
 * `onDepth` hears the number of open layers once it settles (a microtask after the change), so a layer that
 * re-registers within one render, or a press that closes two, reports once.
 */
export interface DismissStack {
  /** Closes the top layer; false when none is open. `target` inside a popover returns focus to its summary. */
  closeTop(target?: EventTarget | null): boolean;
  /** Closes the registered layers outside `target`, and the top popover unless `target` is inside it; true when it closed a popover. */
  pressOutside(target: EventTarget | null): boolean;
  /** Puts `el` on the stack until the returned call takes it off; `close` hides it. `modal`: the press that closes it does nothing else. */
  register(el: Element, close: () => void, modal?: boolean): () => void;
  /** Drops the next synthetic click within `windowMs` (used after a drag or thumb-strip lift). */
  suppressNextClick(windowMs?: number): void;
  readonly open: readonly HTMLDetailsElement[];
  /** The number of open layers. */
  readonly depth: number;
}

/** The app's popovers (`details.pop`); inline `<details>` stay out. */
const POPOVERS = '.pop';

interface Layer { readonly el: Element; close(): void; readonly popover?: HTMLDetailsElement; readonly modal?: boolean }

const isNode = (target: EventTarget | null): target is Node => !!target && typeof (target as Node).nodeType === 'number';
const inside = (layer: Layer, target: EventTarget | null | undefined) => isNode(target ?? null) && layer.el.contains(target as Node);

let current: DismissStack | null = null;

/** Registers a layer on the app's stack (see `DismissStack.register`); a no-op without one. */
export const register = (el: Element, close: () => void, modal = false): (() => void) => current?.register(el, close, modal) ?? (() => {});
/** Drops the next click within `windowMs` via the single capture listener; a no-op without a stack. */
export const suppressNextClick = (windowMs = 400): void => { current?.suppressNextClick(windowMs); };

/** Only the clock stays above point 3D. Toasts stay above a sheet, but below either 3D view. */
export function coverMap(layer: HTMLElement, view: 'sheet' | 'point' | 'route'): () => void {
  const covered = layer.parentElement?.querySelectorAll<HTMLElement>(
    ':scope > :is(#forecast-here,#map,#topbar,#right-rail,#route-host,#packs-host),' +
    (view === 'sheet' ? '' : '#toasts,') +
    (view === 'point' ? '#map-controls > .sh-float,#map-dock > :not(#clock-foot)' : '#map-controls')
  ) ?? [];
  const background = [...covered].filter(node => !node.inert);
  for (const node of background) node.inert = true;
  return () => {
    for (const node of background) node.inert = false;
  };
}

const TABBABLE = ':is(a[href],button,input:not([type=hidden]),select,textarea,summary,[tabindex]):not(:disabled)';

/** Traps Tab and Shift+Tab inside an open modal dialog, skipping hidden, inert, and closed `<details>` descendants. */
export function trapModalFocus(el: HTMLElement, event: KeyboardEvent): void {
  if (event.key !== 'Tab' || event.defaultPrevented || event.ctrlKey || event.metaKey || event.altKey) return;
  const nodes = [...el.querySelectorAll<HTMLElement>(TABBABLE)].filter(node => {
    if (Number(node.getAttribute('tabindex')) < 0 || node.closest('[hidden],[inert]')) return false;
    const details = node.closest('details:not([open])');
    if (details && node.closest('summary')?.parentElement !== details) return false;
    for (let cur: HTMLElement | null = node; cur && cur !== el; cur = cur.parentElement) {
      const style = getComputedStyle(cur);
      if (style.display === 'none' || (cur === node && style.visibility === 'hidden')) return false;
    }
    return true;
  });
  const active = document.activeElement as HTMLElement | null;
  const first = nodes[0];
  const last = nodes[nodes.length - 1];
  if (!nodes.length || active === (event.shiftKey ? first : last) || active === el || !el.contains(active)) {
    event.preventDefault();
    ((event.shiftKey ? last : first) ?? el).focus({ preventScroll: true });
  }
}

export function createDismissStack(doc: Pick<Document, 'addEventListener'>, signal: AbortSignal, onDepth?: (depth: number) => void): DismissStack {
  let stack: Layer[] = [];
  let guard: { until: number; reason: 'gesture' | 'popover' | 'modal' } | null = null;
  let reported = 0, pending = false;
  const live = (layer: Layer) => !layer.popover || (layer.popover.open && layer.popover.isConnected);
  const depth = () => stack.filter(live).length;
  const changed = () => {
    if (!onDepth || pending) return;
    pending = true;
    queueMicrotask(() => {
      pending = false;
      const now = depth();
      if (now !== reported && !signal.aborted) { reported = now; onDepth(now); }
    });
  };
  doc.addEventListener('toggle', event => {
    const details = event.target as HTMLDetailsElement | null;
    if (details?.tagName !== 'DETAILS' || !details.matches(POPOVERS)) return;
    changed();
    stack = stack.filter(layer => layer.el !== details && live(layer));
    if (!details.open) return;
    for (const layer of stack) if (layer.popover && !layer.el.contains(details)) layer.close();
    stack = stack.filter(live);
    stack.push({ el: details, popover: details, close: () => { details.open = false; } });
  }, { capture: true, signal });
  const allowed = (target: EventTarget | null, reason: 'gesture' | 'popover' | 'modal') =>
    (target as Element | null)?.closest?.(reason === 'popover' ? 'summary, [aria-haspopup="dialog"]' : 'summary');
  // The click after a closing press would press whatever lay under the popover; another popover's summary still opens, and after a popover (not a sheet) so does a sheet's button.
  doc.addEventListener('click', event => {
    if (!guard || !isNode(event.target)) return;
    // A thumb switch can dispatch button.click() during an outside press. Only a completed drag
    // should leave keyboard and programmatic clicks alone while awaiting the browser's trailing click.
    if (guard.reason === 'gesture' && event.detail === 0) return;
    const { until, reason } = guard;
    guard = null;
    if (performance.now() >= until) return;
    if (allowed(event.target, reason)) return;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });
  doc.addEventListener('click', event => {
    const popover = isNode(event.target) ? (event.target as Element).closest?.('[data-dismiss]')?.closest<HTMLDetailsElement>(POPOVERS) : null;
    if (popover) popover.open = false;
  }, { signal });
  const take = (layer: Layer) => { stack = stack.filter(item => item !== layer); layer.close(); changed(); };
  const stackApi: DismissStack = {
    closeTop(target) {
      stack = stack.filter(live);
      const top = stack.at(-1);
      if (!top) return false;
      take(top);
      if (top.popover && inside(top, target)) top.el.querySelector<HTMLElement>('summary')?.focus();
      return true;
    },
    pressOutside(target) {
      let modal = false;
      for (const layer of stack) if (!layer.popover && !inside(layer, target)) { take(layer); modal ||= !!layer.modal; }
      stack = stack.filter(live);
      const open = stack.findLast(layer => layer.popover);
      const outside = !!open && !inside(open, target);
      if (outside) take(open);
      guard = modal || outside ? { until: performance.now() + 800, reason: modal ? 'modal' : 'popover' } : null;
      return outside;
    },
    suppressNextClick(windowMs = 400) {
      guard = { until: performance.now() + windowMs, reason: 'gesture' };
    },
    register(el, close, modal = false) {
      const layer: Layer = { el, close, modal };
      stack.push(layer);
      changed();
      return () => { stack = stack.filter(item => item !== layer); changed(); };
    },
    get open() { return stack.flatMap(layer => layer.popover?.open ? [layer.popover] : []); },
    get depth() { return depth(); }
  };
  // Own the whole dismissing press, including controls that commit on pointerup before click.
  doc.addEventListener('pointerdown', event => {
    stackApi.pressOutside(event.target);
    if (!guard || allowed(event.target, guard.reason)) return;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });
  current = stackApi;
  signal.addEventListener('abort', () => { if (current === stackApi) current = null; }, { once: true });
  return stackApi;
}
