/**
 * One stack of open popovers (every `<details>` but the map's own controls), most recently opened on top.
 * Escape and a press outside close only the top one; a press that closed something does nothing
 * else, so a map tap that closes a popover neither moves nor opens the point.
 */
export interface DismissStack {
  /** Closes the top popover; false when none is open. `target` inside it returns focus to its summary. */
  closeTop(target?: EventTarget | null): boolean;
  /** Closes the top popover unless `target` is inside it; true when it closed one. */
  pressOutside(target: EventTarget | null): boolean;
  /** True once after a press closed a popover: the click that follows it does nothing else. */
  consumeClose(): boolean;
  readonly open: readonly HTMLDetailsElement[];
}

const isNode = (target: EventTarget | null): target is Node => !!target && typeof (target as Node).nodeType === 'number';

export function createDismissStack(doc: Pick<Document, 'addEventListener'>, signal: AbortSignal): DismissStack {
  let stack: HTMLDetailsElement[] = [];
  let closedAt = -Infinity;
  doc.addEventListener('toggle', event => {
    const details = event.target as HTMLDetailsElement | null;
    // MapLibre's attribution is a <details> that stays open; it is no popover.
    if (details?.tagName !== 'DETAILS' || details.closest('.maplibregl-control-container')) return;
    stack = stack.filter(item => item !== details && item.open && item.isConnected);
    if (details.open) stack.push(details);
  }, { capture: true, signal });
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
      if (!open || (isNode(target) && open.contains(target))) return false;
      open.open = false;
      stack = stack.filter(item => item !== open);
      closedAt = performance.now();
      return true;
    },
    consumeClose() {
      const recent = performance.now() - closedAt < 800;
      closedAt = -Infinity;
      return recent;
    },
    get open() { return stack.filter(item => item.open); }
  };
}
