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

interface LimitInfo {
  readonly icon: IconName;
  readonly name: string;
  /** Unit of its steps. */
  readonly turn: 'wind' | 'climb' | 'height';
  readonly display: (value: number) => readonly [value: string, unit: string];
}
const WIND = {
  turn: 'wind',
  display: value => [format().wind(value), format().units.wind]
} as const satisfies Partial<LimitInfo>;
const LIMITS: Readonly<Record<LimitId, LimitInfo>> = {
  wind: { ...WIND, icon: 'sock', name: 'Max wind' },
  gust: { ...WIND, icon: 'gust', name: 'Max gusts' },
  land: { ...WIND, icon: 'flag', name: 'Max landing wind' },
  climb: {
    icon: 'lift',
    name: 'Max climb rate',
    turn: 'climb',
    display: value => [format().climb(value), format().units.climb]
  },
  gap: {
    icon: 'cloud',
    name: 'Min cloud base above launch',
    turn: 'height',
    display: value => [`+${format().up(value)}`, format().units.height]
  }
};
function LimitRow({ id }: { readonly id: LimitId }) {
  const { icon, name, display } = LIMITS[id];
  const now = limitsNow()[id];
  const [value, unit] = display(now);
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
  const next = stepped(value, format().turns[LIMITS[id].turn], by);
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
