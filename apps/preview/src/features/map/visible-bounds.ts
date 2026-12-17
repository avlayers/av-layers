/** The map between the top bar and the bottom stack, in the map container's pixels. An open card on a phone stands in that stack. */
export interface VisibleBounds { readonly top: number; readonly bottom: number; readonly width: number }

/**
 * Reads the visible map's bounds from layout once and keeps them until one of the boxes that set them changes size.
 * The reticle and the Clock's stars ask on every frame of a pan or a scrub; reading layout there forces one each frame.
 * The top bar hangs from the top and the stack stands on the bottom, so neither edge moves without its box resizing.
 */
export function createVisibleBounds(container: HTMLElement, root: ParentNode, changed: () => void): { read(): VisibleBounds; destroy(): void } {
  let kept: VisibleBounds | null = null, watch: ResizeObserver | null = null;
  const watched = new WeakSet<Element>();
  return {
    read() {
      if (kept) return kept;
      // Each box reports once when first watched: `changed` then runs before anything has moved, which costs its callers one more reading.
      watch ??= new ResizeObserver(() => { kept = null; changed(); });
      const topbar = root.querySelector<HTMLElement>('#topbar'), dock = root.querySelector<HTMLElement>('#map-dock');
      // Watched once each: watching a box again reports it again, and that report would drop this reading.
      for (const node of [container, topbar, dock]) if (node && !watched.has(node)) { watched.add(node); watch.observe(node); }
      const box = container.getBoundingClientRect(), low = dock?.getBoundingClientRect();
      const top = (topbar?.getBoundingClientRect().bottom ?? box.top) - box.top + 8;
      const lows = low && low.height > 0 && low.top - box.top > top ? [low.top - box.top] : [];
      const bounds = { top, bottom: Math.min(box.height, ...lows) - 8, width: container.clientWidth };
      // Kept only once both edges exist to be watched.
      if (topbar && dock) kept = bounds;
      return bounds;
    },
    destroy() { watch?.disconnect(); }
  };
}
