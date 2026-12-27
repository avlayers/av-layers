/** The back button of the device closes panes and pages before it leaves the app. While one is open, the history has one entry for it. */
import { render } from '../core/frames.ts';
import { foldPages, isReliefLast } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, S } from '../core/state.ts';
import { paneView } from '../parts/panes.ts';

define({
  /** Closes what opened last. In the wide layout a launch always shows a page. */
  back() {
    if (S.naming) return act('named');
    if (S.full) return act('shut');
    if (S.isPicking) return act('layers');
    if (paneView(S.pane)?.deselect?.()) return;
    if (S.tall) S.tall = false;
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
    entry = 'open';
    history.pushState(OPEN, '');
  } else if (entry === 'open' && !isOpen()) {
    entry = 'leaving';
    history.back();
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
