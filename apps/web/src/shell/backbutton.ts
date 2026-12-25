/**
 * The Back of a phone closes what is open before it leaves the app. While something is open the browser's history holds one entry for it; the
 * entry goes when the last thing closes, however that happened.
 */
import { render } from '../core/frames.ts';
import { act } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';

/** On a big screen the panes stand beside the map and cover nothing. */
const isOpen = (): boolean => S.full !== null || S.relief || S.big || (!isWide() && S.pane !== null);

type Entry = 'none' | 'open' | 'leaving';
const MARK = 'open';
let entry: Entry = 'none';
/** After every draw. */
export function keepBack(): void {
  if (entry === 'none' && isOpen()) {
    entry = 'open';
    history.pushState(MARK, '');
  } else if (entry === 'open' && !isOpen()) {
    entry = 'leaving';
    history.back();
  }
}
export function listenBack(): void {
  /* a page that was loaded again still has its entry */
  if (history.state === MARK) entry = 'open';
  addEventListener('popstate', () => {
    const wasOpen = entry === 'open';
    entry = 'none';
    if (wasOpen && isOpen()) act('back');
    else render();
  });
}
