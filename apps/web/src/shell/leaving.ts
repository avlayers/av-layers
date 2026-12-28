/** Fades out panes and pages that a draw removes: their old elements stay on the page until their animation in styles/shell.css has ended. */
import { isStill } from '../core/motion.ts';
import { findPresent } from '../core/present.ts';
import { isPaneBeside } from '../core/size.ts';
import { S } from '../core/state.ts';

/** What can be scrolled in a part. Some parts scroll themselves. */
const listsOf = (el: HTMLElement) => [el, ...el.querySelectorAll<HTMLElement>('[data-scroll]')];
interface Part {
  readonly el: HTMLElement;
  /** How far its lists are scrolled, px. They forget it when a draw removes them. */
  readonly scrolled: readonly number[];
}
/** `copy` takes the place of an element that is used again. */
const partOf = (el: HTMLElement | null, copy = el): Part | null =>
  el && copy && { el: copy, scrolled: listsOf(el).map(({ scrollTop }) => scrollTop) };
interface Parts {
  readonly pane: Part | null;
  readonly launchPage: Part | null;
  readonly page: Part | null;
}
const NO_PARTS: Parts = { pane: null, launchPage: null, page: null };
/** Call it before a draw. */
export function partsNow(root: HTMLElement): Parts {
  if (isStill() || isPaneBeside()) return NO_PARTS;
  const story = findPresent(root, '.story');
  const launchPage = story?.dataset['deep'] === undefined ? findPresent(root, '.story > .over') : null;
  const isChanging = launchPage !== null && (S.pane !== 'launch' || launchPage.dataset['section'] !== S.page);
  return {
    pane: partOf(findPresent(root, '.pane-page')),
    launchPage: isChanging ? partOf(launchPage, launchPage.cloneNode(true) as HTMLElement) : null,
    page: partOf(findPresent(root, '.page'))
  };
}

/** Longer than the animations, in case one does not run, ms. */
const REMOVED_MS = 500;
function fadeOut({ el, scrolled }: Part, into: HTMLElement): void {
  el.dataset['leaving'] = '';
  el.inert = true;
  into.append(el);
  for (const [i, list] of listsOf(el).entries()) list.scrollTop = scrolled[i]!;
  const remove = (): void => el.remove();
  el.addEventListener('animationend', ({ target }) => {
    if (target === el) remove();
  });
  setTimeout(remove, REMOVED_MS);
}
/** Call it after the draw. */
export function fadeOutMissing(root: HTMLElement, { pane, launchPage, page }: Parts): void {
  if (isStill() || isPaneBeside()) return;
  const body = root.querySelector<HTMLElement>('.pane-body');
  const story = findPresent(root, '.story');
  if (pane && !pane.el.isConnected && body && pane.el.childElementCount) fadeOut(pane, body);
  if (launchPage && story && story.dataset['deep'] === undefined) {
    const now = findPresent(root, '.story > .over');
    if (now?.dataset['section'] !== launchPage.el.dataset['section']) fadeOut(launchPage, story);
  }
  if (page && !page.el.isConnected) fadeOut(page, root.querySelector<HTMLElement>('.app') ?? root);
}
