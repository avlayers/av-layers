/** The limits: a pilot type, and each value. */
import { LIMIT_RANGES, PILOT_IDS, pilotOf, PILOTS, type Limits } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Stepper } from '@av/ui';
import { invalidate } from '../../core/feed.ts';
import { format } from '../../core/format.ts';
import { limitsNow } from '../../core/limits.ts';
import { define, named } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { KINDS } from '../../parts/pilots.ts';

interface Limit {
  readonly key: Exclude<keyof Limits, 'steps'>;
  readonly icon: IconName;
  readonly name: string;
  /** Unit of its steps. */
  readonly turn: 'wind' | 'climb' | 'height';
  readonly display: (value: number) => readonly [value: string, unit: string];
}
const wind = (value: number): readonly [string, string] => [format().wind(value), format().units.wind];
const WIND = { turn: 'wind', display: wind } as const;
const LIMITS: readonly Limit[] = [
  { ...WIND, key: 'wind', icon: 'sock', name: 'Wind at launch' },
  { ...WIND, key: 'gust', icon: 'gust', name: 'Gusts' },
  {
    key: 'climb',
    icon: 'lift',
    name: 'Climb rate',
    turn: 'climb',
    display: value => [format().climb(value), format().units.climb]
  },
  { ...WIND, key: 'land', icon: 'flag', name: 'Wind at landing' },
  {
    key: 'gap',
    icon: 'cloud',
    name: 'Cloud base above launch',
    turn: 'height',
    display: value => [`+${format().up(value)}`, format().units.height]
  }
];
/** `hasWind`: with the greatest wind of each type. */
export function Kinds({ hasWind = false }: { readonly hasWind?: boolean }) {
  const current = pilotOf(limitsNow());
  return (
    <div class="who">
      {PILOT_IDS.map(id => (
        <button key={id} aria-pressed={current === id} data-act={`pilot:${id}`}>
          <Icon id={KINDS[id].icon} size="lg" />
          {KINDS[id].name}
          {hasWind && <small>{format().wind(PILOTS[id].wind)}</small>}
        </button>
      ))}
    </div>
  );
}
export const LimitSteppers = () => (
  <>
    {LIMITS.map(({ key, icon, name, display }) => {
      const [value, unit] = display(limitsNow()[key]);
      const sign = <Icon id={icon} />;
      return (
        <Stepper key={key} act={`limit:${key},`} icon={sign} label={name} value={value} unit={unit} isNamed={S.words} />
      );
    })}
  </>
);

function setLimits(limits: Limits): void {
  S.limits = limits;
  S.hasLimits = true;
  invalidate();
}
define({
  pilot: id => setLimits({ ...PILOTS[named(PILOT_IDS, id)] }),
  /** `wind,1` is one step up. */
  limit(text) {
    const [name = '', by] = text.split(',');
    const limit = LIMITS.find(({ key }) => key === name);
    if (!limit) throw new Error(`No limit is called ${name}`);
    const { key, turn } = limit;
    const { steps, ...limits } = limitsNow();
    const next = stepped(limits[key], format().turns[turn], Number(by));
    setLimits({ ...limits, [key]: clamp(next, ...LIMIT_RANGES[key]) });
  }
});
