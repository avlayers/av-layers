/** Whose limits: one of four kinds of pilots, and each number changed by hand. */
import { kmh, PILOT_IDS, PILOTS, type Limits } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Stepper } from '@av/ui';
import { define, named } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { forget, U } from '../../core/world.ts';
import { KINDS } from '../../parts/pilots.ts';

interface Limit {
  readonly key: Exclude<keyof Limits, 'steps'>;
  readonly icon: IconName;
  readonly name: string;
  /** What one tap changes, and how far it goes. */
  readonly turn: 'wind' | 'climb' | 'height';
  readonly least: number;
  readonly most: number;
  readonly say: (value: number) => readonly [words: string, unit: string];
}
const wind = (value: number): readonly [string, string] => [U().wind(value), U().units.wind];
const WIND = { turn: 'wind', least: kmh(5), most: kmh(40), say: wind } as const;
const LIMITS: readonly Limit[] = [
  { ...WIND, key: 'wind', icon: 'sock', name: 'Most wind at launch' },
  { ...WIND, key: 'gust', icon: 'gust', name: 'Strongest gusts', least: kmh(8), most: kmh(50) },
  {
    key: 'climb',
    icon: 'lift',
    name: 'Strongest climbs',
    turn: 'climb',
    least: 0.5,
    most: 6,
    say: value => [U().climb(value), U().units.climb]
  },
  { ...WIND, key: 'land', icon: 'flag', name: 'Most wind at landing' },
  {
    key: 'gap',
    icon: 'cloud',
    name: 'Cloud at least this far above launch',
    turn: 'height',
    least: 0,
    most: 600,
    say: value => [`+${U().up(value)}`, U().units.height]
  }
];
export const Kinds = () => (
  <div class="who">
    {PILOT_IDS.map(id => (
      <button key={id} aria-pressed={S.pilot === id} data-act={`pilot:${id}`}>
        <Icon id={KINDS[id].icon} size={28} weight={2} />
        {KINDS[id].name}
      </button>
    ))}
  </div>
);
export const LimitSteppers = () => (
  <>
    {LIMITS.map(({ key, icon, name, say }) => {
      const [words, unit] = say(S.limits[key]);
      const sign = <Icon id={icon} size={22} weight={2} />;
      return <Stepper key={key} act={`limit:${key},`} icon={sign} label={name} value={words} unit={unit} />;
    })}
  </>
);

/** Every call depends on the limits. */
function setLimits(limits: Limits): void {
  S.limits = limits;
  forget();
}
define({
  pilot(id) {
    S.pilot = named(PILOT_IDS, id);
    setLimits({ ...PILOTS[S.pilot] });
  },
  /** `wind,1`: one step up. */
  limit(text) {
    const [name = '', by] = text.split(',');
    const limit = LIMITS.find(({ key }) => key === name);
    if (!limit) throw new Error(`No limit is called ${name}`);
    const { key, turn, least, most } = limit;
    const next = stepped(S.limits[key], U().turns[turn], Number(by));
    setLimits({ ...S.limits, [key]: clamp(next, least, most) });
  }
});
