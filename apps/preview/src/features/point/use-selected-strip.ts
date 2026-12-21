import { useLayoutEffect, useRef } from 'preact/hooks';

/** Reveal a changed selection within its own horizontal strip. Leave an extra cell for the next scrub step. */
export function useSelectedStrip(selector: string, selection: string | null | undefined, scrub = false) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current, item = strip?.querySelector(selector);
    if (!selection || !strip || !item) return;
    const reveal = () => {
      if (strip.scrollWidth <= strip.clientWidth) return;
      const box = strip.getBoundingClientRect(), cell = item.getBoundingClientRect();
      const margin = scrub ? Math.min(cell.width, (box.width - cell.width) / 2) : 0;
      strip.scrollLeft += Math.min(0, cell.left - box.left - margin) || Math.max(0, cell.right - box.right + margin);
    };
    reveal();
    const observer = new window.ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(item);
    return () => observer.disconnect();
  }, [selector, selection, scrub]);
  return ref;
}
