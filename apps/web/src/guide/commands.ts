/** Commands of the guide. */
import { isStill } from '../core/motion.ts';
import { openPage } from '../core/navigation.ts';
import { define, named } from '../core/run.ts';
import { GUIDE_PAGES, S } from '../core/state.ts';

/** The next draw is over after this time, ms. */
const DRAWN_MS = 40;
function scrollToOpenCard(): void {
  setTimeout(() => {
    const card = document.querySelector('.guide-card[data-open]');
    card?.scrollIntoView({ block: 'nearest', behavior: isStill() ? 'auto' : 'smooth' });
  }, DRAWN_MS);
}
define({
  /** Opens the guide at a page, or at a heading on it: `symbols,Sounding`. */
  guide(text) {
    const [page = '', part = null] = text.split(',');
    S.guide = { page: named(GUIDE_PAGES, page), part, topic: null, probe: null };
    openPage('guide');
  },
  'guide-topic'(id) {
    const topic = S.guide.topic === id ? null : id;
    S.guide = { ...S.guide, topic, probe: null };
    if (topic) scrollToOpenCard();
  }
});
