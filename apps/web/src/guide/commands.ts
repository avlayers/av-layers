/** Turning the pages of the guide. */
import { calm } from '../core/motion.ts';
import { define, named } from '../core/run.ts';
import { GUIDE_PAGES, S } from '../core/state.ts';

/** An open card comes into view with the next draw, ms. */
const AFTER_DRAW_MS = 40;
function showOpenCard(): void {
  setTimeout(() => {
    const card = document.querySelector('.guide-card[data-open]');
    card?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
  }, AFTER_DRAW_MS);
}
define({
  guide(page) {
    S.guide = { page: named(GUIDE_PAGES, page || 'sky'), topic: null, probe: null };
  },
  'guide-topic'(id) {
    const topic = S.guide.topic === id ? null : id;
    S.guide = { ...S.guide, topic, probe: null };
    if (topic) showOpenCard();
  }
});
