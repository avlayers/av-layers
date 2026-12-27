/** A page is scrolled as it was left when the one opened from it closes. */
import type { RefObject } from 'preact';
import { useLayoutEffect } from 'preact/hooks';
import { S } from '../core/state.ts';

/** Scroll positions of the pages below the open one, from the first, px. */
let left: readonly number[] = [];
export function useScrollBack(page: RefObject<HTMLElement>): void {
  useLayoutEffect(() => {
    const depth = S.fullHistory.length;
    const list = page.current!.querySelector<HTMLElement>('[data-scroll]');
    if (list) list.scrollTop = left[depth] ?? 0;
    return () => {
      /* the depth of the next page, or −1 without one */
      const next = S.full ? S.fullHistory.length : -1;
      left = next > depth ? [...left.slice(0, depth), list?.scrollTop ?? 0] : left.slice(0, next + 1);
    };
  }, []);
}
