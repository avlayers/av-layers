import type { RefObject } from 'preact';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import { onBeat } from '@av/state';

/** Draws the component again on every beat (`onBeat`), without the rest of the screen. */
export function useBeat(): void {
  const [, set] = useState(0);
  useEffect(() => onBeat(() => set(n => n + 1)), []);
}
/** Position in an element, 0 to 1. */
export interface Within {
  readonly x: number;
  readonly y: number;
}
/**
 * Where the mouse is in an element. Null over what `isFree` leaves out, and after a press or a turn of the wheel until it moves again;
 * `through` keeps it through both and while a button drags, and null outside the element (a drag holds the pointer past its edge).
 */
export function useMouse(
  element: RefObject<HTMLElement> | HTMLElement,
  isFree?: (target: Element) => boolean,
  through = false
): Within | null {
  const [at, setAt] = useState<Within | null>(null);
  useEffect(() => {
    const el = 'current' in element ? element.current : element;
    if (!el) return;
    const gone = new AbortController();
    const { signal } = gone;
    let frame: number | null = null;
    let next: readonly [x: number, y: number] | null = null;
    // The element's box through a drag: measured at its first frame, so the frames of a pan read no layout.
    let dragBox: DOMRect | null = null;
    let dragging = false;
    // A press that took a mark (a drag of a route point) keeps none while it holds: capture makes its moves look free.
    let pressFree = true;
    const cancel = (): void => {
      if (frame !== null) {
        cancelAnimationFrame(frame);
        frame = null;
      }
      next = null;
    };
    const flush = (): void => {
      frame = null;
      if (!next) return;
      const [clientX, clientY] = next;
      next = null;
      if (!el.isConnected) {
        setAt(null);
        return;
      }
      const { left, top, width, height } = dragging
        ? (dragBox ??= el.getBoundingClientRect())
        : el.getBoundingClientRect();
      const x = (clientX - left) / width;
      const y = (clientY - top) / height;
      setAt(width && height && x >= 0 && x <= 1 && y >= 0 && y <= 1 ? { x, y } : null);
    };
    const clear = (): void => {
      cancel();
      dragBox = null;
      setAt(null);
    };
    const follow = ({ pointerType, buttons, target, clientX, clientY }: PointerEvent): void => {
      if (pointerType !== 'mouse' || (buttons && !(through && pressFree)) || !(isFree?.(target as Element) ?? true)) {
        clear();
        return;
      }
      dragging = buttons > 0;
      if (!dragging) dragBox = null;
      next = [clientX, clientY];
      if (frame === null) frame = requestAnimationFrame(flush);
    };
    el.addEventListener('pointermove', follow, { signal });
    if (through) {
      window.addEventListener('resize', clear, { signal });
      el.addEventListener(
        'pointerdown',
        ({ target }) => {
          dragBox = null;
          pressFree = isFree?.(target as Element) ?? true;
        },
        { signal, capture: true }
      );
    }
    for (const type of through ? ['pointerleave'] : ['pointerdown', 'pointerleave', 'wheel', 'keydown'])
      el.addEventListener(type, clear, { signal, passive: true });
    return () => {
      cancel();
      gone.abort();
    };
  }, [element, isFree, through]);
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
