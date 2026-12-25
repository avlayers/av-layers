/** Turning the pages of the guide. */
import { cover } from '../core/cover.ts';
import { calm } from '../core/motion.ts';
import { define } from '../core/run.ts';
import { S, type GuidePage } from '../core/state.ts';
import { THINGS } from './words.ts';

/** An open card comes into view with the next draw, ms. */
const AFTER_DRAW_MS = 40;
function showOpenCard(): void {
  setTimeout(() => {
    const card = document.querySelector('.guide-card[data-open]');
    card?.scrollIntoView({ block: 'nearest', behavior: calm() ? 'auto' : 'smooth' });
  }, AFTER_DRAW_MS);
}
const isThing = (topic: string): boolean => THINGS.some(([, things]) => things.some(([id]) => id === topic));
define({
  guide(page) {
    S.guide = { page: (page || 'sky') as GuidePage, topic: null, probe: null };
  },
  'guide-topic'(id) {
    const topic = S.guide.topic === id ? null : id;
    S.guide = { ...S.guide, topic, probe: null };
    if (topic) showOpenCard();
  },
  /** From a picture straight to its page. */
  learn(topic) {
    cover('guide');
    S.guide = { page: 'sky', topic: isThing(topic) ? topic : null, probe: null };
  }
});
