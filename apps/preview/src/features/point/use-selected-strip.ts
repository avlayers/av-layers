import { useLayoutEffect, useRef } from 'preact/hooks';

/** Reveal the selected item. A wind strip keeps whole columns and room for the next scrub step. */
export function useSelectedStrip(selector: string, selection: string | null | undefined, columns?: number) {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const strip = ref.current, item = strip?.querySelector(selector);
    if (!selection || !strip || !item) return;
    const reveal = () => {
      if (strip.scrollWidth <= strip.clientWidth) return;
      const box = strip.getBoundingClientRect(), cell = item.getBoundingClientRect();
      const step = columns ? strip.scrollWidth / columns : 0;
      const margin = Math.min(step, (box.width - cell.width) / 2);
      const delta = Math.min(0, cell.left - box.left - margin) || Math.max(0, cell.right - box.right + margin);
      const left = strip.scrollLeft + delta;
      strip.scrollLeft = step ? Math.round(left / step) * step : left;
    };
    reveal();
    const observer = new window.ResizeObserver(reveal);
    observer.observe(strip);
    observer.observe(item);
    return () => observer.disconnect();
  }, [selector, selection, columns]);
  return ref;
}
