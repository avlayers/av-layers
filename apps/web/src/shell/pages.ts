/** Commands that open and close full pages. */
import { closePage, openPage, showMap } from '../core/navigation.ts';
import { define, named } from '../core/run.ts';
import { FULL_PAGES } from '../core/state.ts';

define({
  show: name => openPage(named(FULL_PAGES, name)),
  /** Back to the previous page, or with `all` to the map. */
  shut(how) {
    if (how === 'all') showMap();
    else closePage();
  }
});
