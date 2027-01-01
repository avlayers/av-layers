/** Commands of the guide, and the marker in an open picture. */
import { clamp } from '@av/air/math';
import { update, define, GUIDE_PAGES, isStill, named, openPage, S } from '@av/state';
import { rollback, slider } from '../dom/touch.ts';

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
    update(S, { guide: { page: named(GUIDE_PAGES, page), part, topic: null, probe: null } });
    openPage('guide');
  },
  'guide-topic'(id) {
    const topic = S.guide.topic === id ? null : id;
    update(S, { guide: { ...S.guide, topic, probe: null } });
    if (topic) scrollToOpenCard();
  }
});
/** Step of an arrow key as a share of the picture. */
const STEP = 1 / 12;
const probeAt = (id: string, u: number, v: number): void => {
  update(S, { guide: { ...S.guide, probe: { id, u: clamp(u), v: clamp(v) } } });
};
slider('probe', {
  snapshot: () => rollback(S, 'guide'),
  sideways: true,
  move({ x, y, arg }) {
    probeAt(arg, x, y);
  },
  step(by, arg) {
    const { u, v } = S.guide.probe?.id === arg ? S.guide.probe : { u: 0.5, v: 0.5 };
    probeAt(arg, u + by * STEP, v);
  }
});
