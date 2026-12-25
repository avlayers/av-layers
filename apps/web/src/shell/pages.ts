/** Opening and leaving the pages that cover everything. */
import { cover, toMap, uncover } from '../core/cover.ts';
import { focusLater } from '../core/focus.ts';
import { define } from '../core/run.ts';
import type { FullPage } from '../core/state.ts';

define({
  show(name) {
    cover(name as FullPage);
    if (name === 'find') focusLater('[data-type="search"]');
  },
  /** Back to the page before, or with `all` to the map at once. */
  shut(how) {
    if (how === 'all') toMap();
    else uncover();
  }
});
