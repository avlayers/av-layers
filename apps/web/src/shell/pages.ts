/** Opening and leaving the pages that cover everything. */
import { cover, toMap, uncover } from '../core/cover.ts';
import { define, named } from '../core/run.ts';
import { FULL_PAGES } from '../core/state.ts';

define({
  show: name => cover(named(FULL_PAGES, name)),
  /** Back to the page before, or with `all` to the map at once. */
  shut(how) {
    if (how === 'all') toMap();
    else uncover();
  }
});
