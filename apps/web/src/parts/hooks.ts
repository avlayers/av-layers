import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { onBeat } from '../core/frames.ts';

/** Draws the component again on every beat (core/frames.ts), without the rest of the screen. */
export function useBeat(): void {
  const [, set] = useState(0);
  useEffect(() => onBeat(() => set(n => n + 1)), []);
}
/** Position in an element, 0 to 1. */
export interface Within {
  readonly x: number;
  readonly y: number;
}
/** Where the mouse is in an element. Null after a press or a turn of the wheel until it moves again, and over what `isFree` leaves out. */
export function useMouse(elementNow: () => HTMLElement | null, isFree?: (target: Element) => boolean): Within | null {
  const [at, setAt] = useState<Within | null>(null);
  useEffect(() => {
    const el = elementNow();
    if (!el) return;
    const gone = new AbortController();
    const { signal } = gone;
    const follow = ({ pointerType, buttons, target, clientX, clientY }: PointerEvent): void => {
      const isOver = pointerType === 'mouse' && !buttons && (isFree?.(target as Element) ?? true);
      const { left, top, width, height } = el.getBoundingClientRect();
      setAt(isOver ? { x: (clientX - left) / width, y: (clientY - top) / height } : null);
    };
    el.addEventListener('pointermove', follow, { signal });
    for (const type of ['pointerdown', 'pointerleave', 'wheel'])
      el.addEventListener(type, () => setAt(null), { signal, passive: true });
    return () => gone.abort();
  }, []);
  return at;
}
/** Width of an element in whole px; `guess` until it is on the page. */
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
