/** The limits of the pilot, as sliders. */
import { DEFAULT_LIMITS, LIMIT_COLOURS, LIMIT_IDS, LIMIT_RANGES, type LimitId, type Limits } from '@av/pilot';
import { clamp, mix, stepped } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Slider } from '@av/ui';
import { format } from '../../core/format.ts';
import { render } from '../../core/frames.ts';
import { limitsNow, limitsOf } from '../../core/limits.ts';
import { define, named } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { slider } from '../../core/touch.ts';

const LIMITS = {
  wind: { icon: 'sock', name: 'Max wind' },
  gust: { icon: 'gust', name: 'Max gusts' }
} as const satisfies Record<LimitId, { readonly icon: IconName; readonly name: string }>;
function LimitRow({ id }: { readonly id: LimitId }) {
  const { icon, name } = LIMITS[id];
  const now = limitsNow()[id];
  const value = format().wind(now);
  const { wind: unit } = format().units;
  return (
    <div class="limit">
      <Icon id={icon} />
      <span aria-hidden="true">{name}</span>
      <output>
        {value}
        <small>{unit}</small>
      </output>
      <Slider
        slide={`limit:${id}`}
        label={name}
        now={now}
        range={LIMIT_RANGES[id]}
        text={`${value} ${unit}`}
        colours={LIMIT_COLOURS[id]}
        usual={DEFAULT_LIMITS[id]}
      />
    </div>
  );
}
const isDefault = (): boolean => LIMIT_IDS.every(id => Math.abs(limitsOf(S)[id] - DEFAULT_LIMITS[id]) < 0.01);
export const LimitRows = () => (
  <section>
    <h2>
      Limits
      {!isDefault() && <button data-act="default-limits">Reset</button>}
    </h2>
    {LIMIT_IDS.map(id => (
      <LimitRow key={id} id={id} />
    ))}
  </section>
);

function setLimits(limits: Limits): void {
  S.limits = limits;
  S.hasLimits = true;
}
/** Rounds to a step in the units of the pilot, and moves it `by` steps. */
function setLimit(id: LimitId, value: number, by = 0): void {
  const next = stepped(value, format().turns.wind, by);
  setLimits({ ...limitsOf(S), [id]: clamp(next, ...LIMIT_RANGES[id]) });
}
/** The value at the start of a drag. */
let from = 0;
slider('limit', {
  sideways: true,
  start({ arg }) {
    from = limitsOf(S)[named(LIMIT_IDS, arg)];
  },
  move({ el, arg, dx }) {
    const id = named(LIMIT_IDS, arg);
    const [least, most] = LIMIT_RANGES[id];
    setLimit(id, from + (dx / el.clientWidth) * (most - least));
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
    setLimit(id, limitsOf(S)[id], by);
  }
});
define({ 'default-limits': () => setLimits(DEFAULT_LIMITS) });
