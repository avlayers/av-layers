/** Commands for the number of days on the screen. */
import { openPane } from '../core/navigation.ts';
import { act, define } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S, SPANS } from '../core/state.ts';

define({
  /** The days in the windgram. */
  span(text) {
    S.span = SPANS.find(days => days === Number(text)) ?? 1;
    if (!isWide()) S.page = 'windgram';
  },
  /** The week: the windgram of the open launch, rows below any other pane, or the list of launches. */
  week() {
    const { pane, page, week } = S;
    if (pane === 'launch') act(`span:${page === 'windgram' && S.span === 7 ? 1 : 7}`);
    else if (pane && pane !== 'layers') S.week = !week;
    else {
      openPane('board');
      S.week = true;
    }
  }
});
