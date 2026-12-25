/**
 * What leaves the screen fades instead of blinking out. Before a draw the leaving parts are remembered, after it their old nodes come back for a
 * moment, on top of what replaced them, deaf to fingers. Nothing here knows what a part means.
 */
import { calm } from '../core/motion.ts';
import { isBeside } from '../core/size.ts';

interface Before {
  readonly pane: HTMLElement | null;
  readonly over: HTMLElement | null;
  readonly page: HTMLElement | null;
}
const find = (root: HTMLElement, selector: string): HTMLElement | null =>
  root.querySelector<HTMLElement>(`${selector}:not([data-ghost])`);
export const remember = (root: HTMLElement): Before => ({
  pane: find(root, '.pane-page'),
  over: (find(root, '.story > .over')?.cloneNode(true) as HTMLElement | null) ?? null,
  page: find(root, '.page')
});

function haunt(ghost: HTMLElement, into: HTMLElement, frames: Keyframe[], ms: number): void {
  ghost.dataset['ghost'] = '';
  ghost.setAttribute('aria-hidden', 'true');
  into.append(ghost);
  const leave = () => ghost.remove();
  ghost.animate(frames, { duration: ms, easing: 'ease-out', fill: 'forwards' }).onfinish = leave;
  setTimeout(leave, ms + 260);
}
const FADE: Keyframe[] = [{ opacity: 1 }, { opacity: 0 }];
/** Drops what is still fading, for tests. @internal */
export function exorcise(root: HTMLElement): void {
  for (const ghost of root.querySelectorAll('[data-ghost]')) ghost.remove();
}
/** After the draw. */
export function mourn(root: HTMLElement, { pane, over, page }: Before): void {
  if (calm() || isBeside()) return;
  const body = root.querySelector<HTMLElement>('.pane-body');
  const story = find(root, '.story');
  if (pane && !pane.isConnected && body && pane.childElementCount) haunt(pane, body, FADE, 170);
  if (over && story && story.dataset['deep'] === undefined) {
    const now = find(root, '.story > .over');
    if (!now || now.dataset['section'] !== over.dataset['section']) haunt(over, story, FADE, 190);
  }
  if (page && !page.isConnected)
    haunt(
      page,
      root.querySelector<HTMLElement>('.app') ?? root,
      [
        { opacity: 1, transform: 'none' },
        { opacity: 0, transform: 'translateY(26px)' }
      ],
      200
    );
}
