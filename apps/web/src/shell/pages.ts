/** Commands that open and close full pages. */
import { cover, toMap, uncover } from '../core/cover.ts';
import { define, named } from '../core/run.ts';
import { FULL_PAGES } from '../core/state.ts';

define({
  show: name => cover(named(FULL_PAGES, name)),
  /** Back to the previous page, or with `all` to the map. */
  shut(how) {
    if (how === 'all') toMap();
    else uncover();
  }
});
