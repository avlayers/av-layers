import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { onBeat } from '../core/frames.ts';

/** Draws the component again on every beat (core/beat.ts), without the rest of the screen. */
export function useBeat(): void {
  const [, set] = useState(0);
  useEffect(() => onBeat(() => set(n => n + 1)), []);
}
/** Width of an element in whole pixels; `guess` until it is on the page. */
export function useWidth<T extends HTMLElement>(guess: number): readonly [RefObject<T>, number] {
  const ref = useRef<T>(null);
  const [width, set] = useState(guess);
  useLayoutEffect(() => {
    const el = ref.current;
    if (!el) return;
    const read = () => {
      if (el.clientWidth) set(Math.round(el.clientWidth));
    };
    read();
    const watch = new ResizeObserver(read);
    watch.observe(el);
    return () => watch.disconnect();
  }, []);
  return [ref, width];
}
