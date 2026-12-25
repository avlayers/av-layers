/** Fades out panes and pages that a draw removes: their old elements stay on the page until their animation in styles/shell.css has ended. */
import { isStill } from '../core/motion.ts';
import { isPaneBeside } from '../core/size.ts';

interface Parts {
  readonly pane: HTMLElement | null;
  readonly launchPage: HTMLElement | null;
  readonly page: HTMLElement | null;
}
const find = (root: HTMLElement, selector: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`${selector}:not([data-leaving])`);
/** Call it before a draw. */
export const partsNow = (root: HTMLElement): Parts => ({
  pane: find(root, '.pane-page'),
  /* its element is used again for the next page, so it is copied */
  launchPage: (find(root, '.story > .over')?.cloneNode(true) as HTMLElement | null) ?? null,
  page: find(root, '.page')
});

/** Longer than the animations, in case one does not run, ms. */
const REMOVED_MS = 500;
function fadeOut(part: HTMLElement, into: HTMLElement): void {
  part.dataset['leaving'] = '';
  part.inert = true;
  into.append(part);
  const remove = (): void => part.remove();
  part.addEventListener('animationend', ({ target }) => {
    if (target === part) remove();
  });
  setTimeout(remove, REMOVED_MS);
}
/** @internal for tests */
export function removeLeaving(root: HTMLElement): void {
  for (const part of root.querySelectorAll('[data-leaving]')) part.remove();
}
/** Call it after the draw. */
export function fadeOutMissing(root: HTMLElement, { pane, launchPage, page }: Parts): void {
  if (isStill() || isPaneBeside()) return;
  const body = root.querySelector<HTMLElement>('.pane-body');
  const story = find(root, '.story');
  if (pane && !pane.isConnected && body && pane.childElementCount) fadeOut(pane, body);
  if (launchPage && story && story.dataset['deep'] === undefined) {
    const now = find(root, '.story > .over');
    if (!now || now.dataset['section'] !== launchPage.dataset['section']) fadeOut(launchPage, story);
  }
  if (page && !page.isConnected) fadeOut(page, root.querySelector<HTMLElement>('.app') ?? root);
}
