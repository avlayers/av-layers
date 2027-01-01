/** Commands for the pages of a launch. */
import {
  update,
  act,
  define,
  showSection,
  foldPages,
  inPane,
  isPaneBeside,
  isWide,
  LAUNCH_PAGES,
  named,
  S,
  SPANS,
  type LaunchPage
} from '@av/state';

/** A fling can change tabs after the address was written at pointer release. */
export function readSection(page: LaunchPage): void {
  if (inPane() === 'launch' && S.page && S.page !== page) act(`section-read:${page}`);
}

define({
  /** Follow a scroll without moving the pane or jumping to the start of the section. */
  'section-read'(page) {
    showSection(page);
  },
  /** Opens a page of the launch, or without a name the current hour. The tab of the open page opens all pages. */
  page(name) {
    if (!name) {
      foldPages();
      return;
    }
    const page = named(LAUNCH_PAGES, name);
    if (S.pane === 'launch' && S.page === page && !isPaneBeside()) update(S, { tall: true });
    showSection(page);
  },
  /** The number of days in the windgram. */
  span(days) {
    update(S, { span: SPANS.find(count => count === Number(days)) ?? 1 });
    if (!isWide()) showSection('windgram');
  }
});
