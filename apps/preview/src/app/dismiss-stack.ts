/**
 * One stack of open popovers (the `<details>` in `POPOVERS`), most recently opened on top.
 * Escape and a press outside close only the top one; the click of a press that closed something is
 * swallowed, so a map tap that closes a popover neither moves nor opens the point.
 */
export interface DismissStack {
  /** Closes the top popover; false when none is open. `target` inside it returns focus to its summary. */
  closeTop(target?: EventTarget | null): boolean;
  /** Closes the top popover unless `target` is inside it; true when it closed one. */
  pressOutside(target: EventTarget | null): boolean;
  readonly open: readonly HTMLDetailsElement[];
}

/** The app's popovers; inline `<details>` (the attribution, folded sections) stay out. */
const POPOVERS = '#model-picker, #legend-key, #point-settings, .av-windgram-key-pop, #shortcut-help, #more-menu, #wind-height, #route-more, #route-xctrack';

const isNode = (target: EventTarget | null): target is Node => !!target && typeof (target as Node).nodeType === 'number';

export function createDismissStack(doc: Pick<Document, 'addEventListener'>, signal: AbortSignal): DismissStack {
  let stack: HTMLDetailsElement[] = [];
  let closedAt = -Infinity;
  doc.addEventListener('toggle', event => {
    const details = event.target as HTMLDetailsElement | null;
    if (details?.tagName !== 'DETAILS' || !details.matches(POPOVERS)) return;
    stack = stack.filter(item => item !== details && item.open && item.isConnected);
    if (details.open) stack.push(details);
  }, { capture: true, signal });
  // The click after a closing press would press whatever lay under the popover; another popover's summary still opens.
  doc.addEventListener('click', event => {
    if (!isNode(event.target) || (event.target as Element).closest?.('summary') || !consume()) return;
    event.preventDefault();
    event.stopPropagation();
  }, { capture: true, signal });
  const consume = (): boolean => {
    const recent = performance.now() - closedAt < 800;
    closedAt = -Infinity;
    return recent;
  };
  const top = (): HTMLDetailsElement | null => {
    stack = stack.filter(item => item.open && item.isConnected);
    return stack.at(-1) ?? null;
  };
  return {
    closeTop(target) {
      const open = top();
      if (!open) return false;
      const inside = isNode(target ?? null) && open.contains(target as Node);
      open.open = false;
      stack = stack.filter(item => item !== open);
      if (inside) open.querySelector<HTMLElement>('summary')?.focus();
      return true;
    },
    pressOutside(target) {
      const open = top();
      if (!open || (isNode(target) && open.contains(target))) { closedAt = -Infinity; return false; }
      open.open = false;
      stack = stack.filter(item => item !== open);
      closedAt = performance.now();
      return true;
    },
    get open() { return stack.filter(item => item.open); }
  };
}
