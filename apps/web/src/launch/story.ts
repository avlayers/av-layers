/** One scroll area for the charts of a fully open launch. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import { easeInOut, mix } from '@av/air/math';
import { animate, LAUNCH_PAGES, named, stopAnimation, watch, type LaunchPage } from '@av/state';
import { durations } from '@av/tokens';
import { isMoving } from '../parts/pane/index.ts';

/** A section is current once its top is above this share of the screen. */
const READ = 0.3;
function startOf(story: HTMLElement, page: LaunchPage): number | null {
  const part = story.querySelector<HTMLElement>(`[data-section="${page}"]:not([data-leaving])`);
  return part && Math.min(part.offsetTop, story.scrollHeight - story.clientHeight);
}
export function useStory(open: LaunchPage, deep: boolean, added: number, onRead: (page: LaunchPage) => void) {
  const ref = useRef<HTMLDivElement>(null);
  const anchoring = useRef(true);
  const written = useRef<number | null>(null);
  const move = (story: HTMLElement, top: number) => {
    story.scrollTop = top;
    written.current = story.scrollTop;
  };
  // Anchor the selected section as the pages below it arrive. Reading a new section keeps its scroll position.
  useLayoutEffect(() => {
    if (!deep) {
      anchoring.current = true;
      return;
    }
    if (!anchoring.current) return;
    const story = ref.current!;
    const top = startOf(story, open);
    if (top !== null) move(story, top);
  }, [deep, added, open]);
  // Until the last chart mounts the scroll range can still grow. Keep anchoring instead of animating to an early limit.
  const complete = added >= LAUNCH_PAGES.length - 1;
  // A tab can be tapped again to return to its start, even if the selection did not change.
  useLayoutEffect(() => {
    if (!deep) return;
    const story = ref.current!;
    const unwatch = watch((name, id) => {
      if (name !== 'page' || !id) return;
      const from = story.scrollTop;
      const to = complete ? startOf(story, named(LAUNCH_PAGES, id)) : null;
      anchoring.current = to === null;
      if (to === null) stopAnimation('story');
      else animate('story', durations.page, share => move(story, mix(from, to, share)), undefined, easeInOut);
    });
    return () => {
      unwatch();
      stopAnimation('story');
    };
  }, [deep, complete]);
  const onScroll = () => {
    const story = ref.current;
    if (!story || story.scrollTop === written.current || isMoving()) return;
    anchoring.current = false;
    written.current = null;
    stopAnimation('story');
    const line = story.scrollTop + story.clientHeight * READ;
    const parts = story.querySelectorAll<HTMLElement>('[data-section]:not([data-leaving])');
    const read = [...parts].findLast(part => part.offsetTop <= line)?.dataset['section'];
    if (read) onRead(named(LAUNCH_PAGES, read));
  };
  return { ref, onScroll: deep ? onScroll : undefined };
}
