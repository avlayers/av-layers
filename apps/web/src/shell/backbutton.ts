/** The back button of the device closes panes and pages before it leaves the app. While one is open, the history has one entry for it. */
import { render } from '../core/frames.ts';
import { showDay } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, S } from '../core/state.ts';
import { paneView } from '../parts/panes.ts';

define({
  /** Closes the topmost part. The 3D view is below the panes. */
  back() {
    if (S.naming) return act('named');
    if (S.full) return act('shut');
    if (S.isLarge) return act('big');
    if (paneView(S.pane)?.deselect?.()) return;
    if (S.tall) S.tall = false;
    else if (S.page && !S.paneHistory.length) {
      S.page = null;
      showDay();
    } else act(isIn3d() && !S.pane ? 'relief' : 'leave');
  }
});

/** In the wide layout panes are beside the map, so they do not count. */
const isOpen = (): boolean => S.full !== null || isIn3d() || S.isLarge || (!isWide() && S.pane !== null);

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
