/** Opening and leaving the pages that cover everything. */
import { cover, toMap, uncover } from '../core/cover.ts';
import { define } from '../core/run.ts';
import type { FullPage } from '../core/state.ts';

define({
  show: name => cover(name as FullPage),
  /** Back to the page before, or with `all` to the map at once. */
  shut(how) {
    if (how === 'all') toMap();
    else uncover();
  }
});
