/** Commands that open and close full pages. */
import { closePage, define, FULL_PAGES, named, openPage, showMap } from '@av/state';

define({
  show: name => openPage(named(FULL_PAGES, name)),
  /** Back to the previous page, or with `all` to the map. */
  shut(how) {
    if (how === 'all') showMap();
    else closePage();
  }
});
