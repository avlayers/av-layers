/** At full height the pages of a launch are one long page, and its tabs scroll to their sections. */
import { easeInOut, mix } from '@av/sky/math';
import { durations } from '@av/tokens';
import { render } from '../../core/frames.ts';
import { animate } from '../../core/motion.ts';
import { named } from '../../core/run.ts';
import { LAUNCH_PAGES, S, type LaunchPage } from '../../core/state.ts';
import { isMoving } from './motion.ts';
import { findIn } from './stops.ts';

/** The tabs do not follow the scroll position for this long after a tap, ms. */
const QUIET_MS = 420;
/** A section is current once its top is above this share of the screen. */
const READ = 0.3;
let quietUntil = 0;

/** The scrolling element, and the position at which a section starts. */
function startOf(page: LaunchPage): { readonly story: HTMLElement; readonly top: number } | null {
  const part = findIn(`[data-section="${page}"]`);
  const story = part?.parentElement?.closest<HTMLElement>('[data-scroll]');
  return part && story ? { story, top: Math.min(part.offsetTop, story.scrollHeight - story.clientHeight) } : null;
}
export function showPage(page: LaunchPage): void {
  const start = startOf(page);
  if (start) start.story.scrollTop = start.top;
}
export function scrollTo(page: LaunchPage): void {
  const start = startOf(page);
  if (!start) return;
  const { story, top: to } = start;
  const from = story.scrollTop;
  quietUntil = performance.now() + QUIET_MS;
  animate(
    'story',
    durations.page,
    share => {
      story.scrollTop = mix(from, to, share);
    },
    undefined,
    easeInOut
  );
}
/** Selects the tab of the current section. */
export function onStoryScroll(): void {
  const story = findIn('.story');
  if (!story || !S.tall || performance.now() < quietUntil || isMoving()) return;
  const line = story.scrollTop + story.clientHeight * READ;
  const parts = [...story.querySelectorAll<HTMLElement>('[data-section]')];
  const read = parts.findLast(part => part.offsetTop <= line)?.dataset['section'] ?? 'windgram';
  if (read === S.page) return;
  S.page = named(LAUNCH_PAGES, read);
  render();
}
