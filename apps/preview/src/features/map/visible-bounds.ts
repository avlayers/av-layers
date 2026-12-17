import { isPhoneLayout } from '../../platform/layout';

/** The map between the top bar and the bottom stack, in the map container's pixels; on a phone also above an open card. */
export interface VisibleBounds { readonly top: number; readonly bottom: number; readonly width: number }

/**
 * Reads the visible map's bounds from layout once and keeps them until one of the boxes that set them changes size.
 * The reticle and the Clock's stars ask on every frame of a pan or a scrub; reading layout there forces one each frame.
 */
export function createVisibleBounds(container: HTMLElement, root: HTMLElement, changed: () => void): { read(): VisibleBounds; destroy(): void } {
  let kept: VisibleBounds | null = null;
  const watched = new WeakSet<Element>();
  // Each box reports once when first watched: `changed` then runs before anything has moved, which costs its callers one more reading.
  let watch: ResizeObserver | null = null;
  const drop = () => { kept = null; changed(); };
  return {
    read() {
      if (kept) return kept;
      const nodes = ['#topbar', '#map-dock', '#point-summary'].map(selector => root.querySelector<HTMLElement>(selector));
      // Watched once each: watching a box again reports it again, and that report would drop this reading.
      if (!watch) {
        watch = new ResizeObserver(drop);
        // A card rises into place under a transform, which moves its box without resizing it: read again where it comes to rest.
        root.addEventListener('animationend', drop);
        root.addEventListener('transitionend', drop);
      }
      for (const node of [container, ...nodes]) if (node && !watched.has(node)) { watched.add(node); watch.observe(node); }
      const box = container.getBoundingClientRect(), [topbar, dock, card] = nodes.map(node => node?.getBoundingClientRect());
      const top = (topbar?.bottom ?? box.top) - box.top + 8;
      const lows = [dock, isPhoneLayout() && !nodes[2]?.hidden ? card : undefined].filter(rect => rect && rect.height > 0).map(rect => rect!.top - box.top).filter(y => y > top);
      return kept = { top, bottom: Math.min(box.height, ...lows) - 8, width: box.width };
    },
    destroy() {
      if (!watch) return;
      watch.disconnect();
      root.removeEventListener('animationend', drop);
      root.removeEventListener('transitionend', drop);
    }
  };
}
