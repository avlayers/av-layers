/** Opening and leaving the pages that cover everything. Back goes to the page before, then to the map; `shut:all` to the map at once. */
import { define } from '../core/run.ts';
import { S, type FullPage } from '../core/state.ts';

function show(page: FullPage): void {
  if (S.full === page) return;
  S.trail = S.full ? [...S.trail, S.full] : [];
  S.full = page;
  if (page === 'find') focusLater('[data-type="search"]');
}
function shut(how: string): void {
  S.full = how === 'all' ? null : (S.trail.at(-1) ?? null);
  S.trail = S.full ? S.trail.slice(0, -1) : [];
  /* a sent link was checked against the limits of whoever sent it; on the map the reader's own hold */
  if (!S.full && S.sent) {
    Object.assign(S, S.sent.own);
    S.sent = null;
  }
}
/** The keyboard comes up with the page, on phones that allow it. */
function focusLater(selector: string): void {
  if (typeof document !== 'undefined')
    setTimeout(() => document.querySelector<HTMLElement>(selector)?.focus({ preventScroll: true }), 60);
}
define({
  show: name => {
    show(name as FullPage);
  },
  shut
});
