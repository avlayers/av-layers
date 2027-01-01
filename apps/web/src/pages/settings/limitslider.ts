/** Changes the limits of the pilot: the sliders, and the way back to the usual ones. */
import { DEFAULT_LIMITS, LIMIT_IDS, LIMIT_RANGES, type LimitId, type Limits } from '@av/pilot';
import { clamp, mix, stepped } from '@av/air/math';
import { define, format, limitsOf, named, render, S } from '@av/state';
import { rollback, slider } from '../../dom/touch.ts';

function setLimits(limits: Limits): void {
  S.limits = limits;
  S.hasLimits = true;
}
/** Rounds to a step in the units of the pilot, and moves it `by` steps. Gusts are never below the wind, so one limit can take the other along. */
function setLimit(id: LimitId, value: number, { from = limitsOf(S), by = 0 } = {}): void {
  const next = clamp(stepped(value, format().turns.wind, by), ...LIMIT_RANGES[id]);
  if (id === 'wind') setLimits({ wind: next, gust: Math.max(next, from.gust) });
  else setLimits({ wind: Math.min(next, from.wind), gust: next });
}
/** The limits at the start of a drag. */
let from = DEFAULT_LIMITS;
slider('limit', {
  snapshot: () => rollback(S, 'limits', 'hasLimits'),
  sideways: true,
  start() {
    from = limitsOf(S);
  },
  move({ el, arg, dx }) {
    const id = named(LIMIT_IDS, arg);
    const [least, most] = LIMIT_RANGES[id];
    setLimit(id, from[id] + (dx / el.clientWidth) * (most - least), { from });
    render();
  },
  end({ arg, x }, isTap) {
    if (!isTap) return;
    const id = named(LIMIT_IDS, arg);
    const [least, most] = LIMIT_RANGES[id];
    setLimit(id, mix(least, most, x));
    render();
  },
  step(by, arg) {
    const id = named(LIMIT_IDS, arg);
    setLimit(id, limitsOf(S)[id], { by });
  }
});
define({ 'default-limits': () => setLimits(DEFAULT_LIMITS) });
