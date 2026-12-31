/** Commands for the pages of a launch. */
import { define, foldPages, isPaneBeside, isWide, LAUNCH_PAGES, named, S, SPANS } from '@av/state';
import { isDeep, scrollTo } from '../parts/pane/index.ts';

define({
  /** Opens a page of the launch, or without a name the current hour. The tab of the open page opens all pages. */
  page(name) {
    if (!name) {
      foldPages();
      return;
    }
    const page = named(LAUNCH_PAGES, name);
    const isOpen = S.pane === 'launch';
    if (isOpen && S.page === page && !isPaneBeside()) S.tall = true;
    S.page = page;
    if (isOpen && (S.tall || isDeep())) scrollTo(page);
  },
  /** The number of days in the windgram. */
  span(days) {
    S.span = SPANS.find(count => count === Number(days)) ?? 1;
    if (!isWide()) S.page = 'windgram';
  }
});
