/** On the full screen the pages of a launch are one long story, and their names are places in it. */
import { inOut, mix } from '@av/sky/math';
import { render } from '../../core/frames.ts';
import { animate } from '../../core/motion.ts';
import { named } from '../../core/run.ts';
import { LAUNCH_PAGES, S, type LaunchPage } from '../../core/state.ts';
import { isMoving } from './motion.ts';
import { findIn } from './stops.ts';

const SCROLL_MS = 340;
/** While the story scrolls by itself, and a moment longer, the names stay as they are, ms. */
const QUIET_MS = 420;
/** A page is being read once its top is this far up, share of the screen. */
const READ = 0.3;
let quietUntil = 0;

/** The scroller and the position in it at which a page starts. */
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
    SCROLL_MS,
    share => {
      story.scrollTop = mix(from, to, share);
    },
    undefined,
    inOut
  );
}
/** The name lights up for what you are reading. */
export function onStoryScroll(): void {
  const story = findIn('.story');
  if (!story || !S.tall || performance.now() < quietUntil || isMoving()) return;
  const line = story.scrollTop + story.clientHeight * READ;
  const parts = [...story.querySelectorAll<HTMLElement>('[data-section]')];
  const read = parts.findLast(part => part.offsetTop <= line)?.dataset['section'] ?? 'sky';
  if (read === S.page) return;
  S.page = named(LAUNCH_PAGES, read);
  render();
}
