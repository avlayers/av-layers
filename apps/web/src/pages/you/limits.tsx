/** Whose limits: one of four kinds of pilots, and each number changed by hand. */
import { kmh, PILOTS, type Limits, type PilotId } from '@av/pilot';
import { clamp } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon, Stepper } from '@av/ui';
import { define } from '../../core/run.ts';
import { S } from '../../core/state.ts';
import { forget, U } from '../../core/world.ts';

/** In a metre. */
const FEET = 3.28084;
const KINDS: readonly { readonly id: PilotId; readonly icon: IconName; readonly name: string }[] = [
  { id: 'student', icon: 'learn', name: 'Student' },
  { id: 'tandem', icon: 'tandem', name: 'Tandem' },
  { id: 'local', icon: 'you', name: 'Local' },
  { id: 'xc', icon: 'xc', name: 'XC' }
];
interface Limit {
  readonly key: Exclude<keyof Limits, 'steps'>;
  readonly icon: IconName;
  readonly name: string;
  /** One tap, a round number in the pilot's own unit, and how far it goes; all in SI units. */
  readonly step: () => number;
  readonly least: number;
  readonly most: number;
  readonly say: (value: number) => readonly [words: string, unit: string];
}
const wind = (value: number): readonly [string, string] => [U().wind(value), U().units.wind];
const windStep = (): number => (U().units.wind === 'm/s' ? 0.5 : U().steps.wind);
const climbStep = (): number => (U().units.climb === 'm/s' ? 0.1 : 2 * U().steps.climb);
const gapStep = (): number => (U().units.height === 'm' ? 50 : 100 / FEET);
const WIND = { step: windStep, least: kmh(5), most: kmh(40), say: wind };
const LIMITS: readonly Limit[] = [
  { ...WIND, key: 'wind', icon: 'sock', name: 'Most wind at launch' },
  { ...WIND, key: 'gust', icon: 'gust', name: 'Strongest gusts', least: kmh(8), most: kmh(50) },
  {
    key: 'climb',
    icon: 'lift',
    name: 'Strongest climbs',
    step: climbStep,
    least: 0.5,
    most: 6,
    say: value => [U().climb(value), U().units.climb]
  },
  { ...WIND, key: 'land', icon: 'flag', name: 'Most wind at landing' },
  {
    key: 'gap',
    icon: 'cloud',
    name: 'Cloud at least this far above launch',
    step: gapStep,
    least: 0,
    most: 600,
    say: value => [`+${U().up(value)}`, U().units.height]
  }
];
export const Kinds = () => (
  <div class="who">
    {KINDS.map(({ id, icon, name }) => (
      <button key={id} aria-pressed={S.pilot === id} data-act={`pilot:${id}`}>
        <Icon id={icon} size={28} weight={2} />
        {name}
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
    if (!Object.hasOwn(PILOTS, id)) return;
    S.pilot = id as PilotId;
    setLimits({ ...PILOTS[id as PilotId] });
  },
  /** `wind,1`: one step up. */
  limit(text) {
    const [name, by] = text.split(',');
    const limit = LIMITS.find(({ key }) => key === name);
    if (!limit) return;
    const { key, least, most } = limit;
    const step = limit.step();
    const steps = Math.round(S.limits[key] / step) + Number(by);
    setLimits({ ...S.limits, [key]: clamp(steps * step, least, most) });
  }
});
