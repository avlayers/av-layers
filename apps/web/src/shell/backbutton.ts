/** The back button of the device closes panes and pages before it leaves the app. While one is open, the history has one entry for it. */
import { update, act, cancelRouteDrag, define, foldPages, isIn3d, isReliefLast, isWide, render, S } from '@av/state';
import { paneView } from '../parts/panes.ts';
import { closeReliefMenu } from '../relief/menu.ts';

define({
  /** Closes what opened last. In the wide layout a launch always shows a page. */
  back() {
    cancelRouteDrag();
    if (S.full) return act('shut');
    if (S.nameDraft) return act('name-undo');
    if (S.isPicking) return act('layers');
    if (closeReliefMenu()) return;
    if (paneView(S.pane)?.deselect?.()) return;
    if (S.tall) update(S, { tall: false });
    else if (isReliefLast()) act('relief');
    else if (S.page && !S.paneHistory.length && !isWide()) foldPages();
    else act('leave');
  }
});

const isOpen = (): boolean => S.full !== null || isIn3d() || S.isPicking || S.pane !== null;

type Entry = 'none' | 'open' | 'leaving';
const OPEN = 'open';
let entry: Entry = 'none';
/** Call it after every draw. */
export function keepBack(): void {
  if (entry === 'none' && isOpen()) {
    try {
      history.pushState(OPEN, '');
      entry = 'open';
    } catch {
      /* A rate-limited push leaves no entry for the close button to unwind. */
    }
  } else if (entry === 'open' && !isOpen()) {
    entry = 'leaving';
    try {
      history.back();
    } catch {
      entry = 'open';
    }
  }
}
export function listenBack(): void {
  /* the entry is still there after a reload */
  if (history.state === OPEN) entry = 'open';
  addEventListener('popstate', () => {
    const wasOpen = entry === 'open';
    entry = 'none';
    if (wasOpen && isOpen()) act('back');
    else render();
  });
}
