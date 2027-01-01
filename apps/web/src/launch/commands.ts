/** Commands for the pages of a launch. */
import {
  define,
  foldPages,
  inPane,
  isPaneBeside,
  isWide,
  LAUNCH_PAGES,
  named,
  render,
  S,
  SPANS,
  type LaunchPage
} from '@av/state';

/** Following a scroll keeps the pane at its current height, even when the tab changes. */
export function readSection(page: LaunchPage): void {
  if (inPane() !== 'launch' || !S.page || S.page === page) return;
  S.page = page;
  render();
}

define({
  /** Opens a page of the launch, or without a name the current hour. The tab of the open page opens all pages. */
  page(name) {
    if (!name) {
      foldPages();
      return;
    }
    const page = named(LAUNCH_PAGES, name);
    if (S.pane === 'launch' && S.page === page && !isPaneBeside()) S.tall = true;
    S.page = page;
  },
  /** The number of days in the windgram. */
  span(days) {
    S.span = SPANS.find(count => count === Number(days)) ?? 1;
    if (!isWide()) S.page = 'windgram';
  }
});
