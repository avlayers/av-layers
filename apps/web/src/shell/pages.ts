/** Commands that open and close full pages. */
import { closePage, define, FULL_PAGES, named, openPage, showMap, stopPlay } from '@av/state';

define({
  show(name) {
    const page = named(FULL_PAGES, name);
    if (page === 'share') stopPlay();
    openPage(page);
  },
  /** Back to the previous page, or with `all` to the map. */
  shut(how) {
    if (how === 'all') showMap();
    else closePage();
  }
});
