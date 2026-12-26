/** The back button of the device closes panes and pages before it leaves the app. While one is open, the history has one entry for it. */
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, S } from '../core/state.ts';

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
