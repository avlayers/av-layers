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

export function scrollTo(page: LaunchPage): void {
  const part = findIn(`[data-section="${page}"]`);
  const story = part?.closest<HTMLElement>('[data-scroll]');
  if (!part || !story) return;
  const from = story.scrollTop;
  const to = Math.min(part.offsetTop, story.scrollHeight - story.clientHeight);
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
