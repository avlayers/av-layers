/** The settings of a glide as dials, dragged sideways or tapped at the ends, and the height at the start, dragged on the picture. */
import { compact, GLIDE_RANGES, WING_RANGES, type ValueRange } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import { asSlider } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon, Word } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { define, named } from '../core/run.ts';
import { glideWing, S, type GlideSettings } from '../core/state.ts';
import { DIAL_PX, inSteps, slider } from '../core/touch.ts';
import { glideStart } from './start.ts';

const DIAL_IDS = ['ratio', 'speed', 'sink', 'startHeight', 'goalHeight'] as const;
type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  /** On the dial. A long press shows the name, and labels the short one. */
  readonly icon: IconName;
  readonly short: string;
  readonly name: string;
  readonly range: ValueRange;
  readonly value: () => number;
  readonly turn: (steps: number) => void;
  readonly say: () => readonly [value: string, unit: string];
}
/** Changes the settings of the glide. Those of a link do not replace the ones of the pilot. */
function refit(change: Partial<GlideSettings>): void {
  const holder = S.glide.wing ? S.glide : S;
  holder.wing = { ...glideWing(S), ...change };
}
/** The ground at the start, m above the sea, from where on the start has an altitude. Null while heights are AGL, or while it is not known. */
const groundBelow = (): number | null => (S.above ? null : (glideStart()?.ground ?? null));
/** Steps of the height at the start, m: larger ones higher up. */
function stepAt(metres: number): number {
  const { low, height } = format().turns;
  if (metres < 100) return low;
  return metres < 500 ? height : 2 * height;
}
/** Sets the height above the ground, in round numbers of the altitude. */
function startAt(metres: number, step?: number, by?: number): void {
  const { low } = format().turns;
  const ground = groundBelow() ?? 0;
  S.glide.startHeight = clamp(stepped(ground + metres, step ?? low, by, low) - ground, ...GLIDE_RANGES.start);
}
function climbSteps(steps: number): void {
  const by = Math.sign(steps);
  for (let i = 0; i < Math.abs(steps); i++) {
    const { startHeight } = S.glide;
    startAt(startHeight, stepAt(by > 0 ? startHeight : startHeight - 1), by);
  }
}
const DIALS: Readonly<Record<DialId, Dial>> = {
  ratio: {
    icon: 'slope',
    short: 'Ratio',
    name: 'Glide ratio',
    range: WING_RANGES.ratio,
    value: () => glideWing(S).ratio,
    turn: steps => refit({ ratio: clamp(glideWing(S).ratio + steps * 0.5, ...WING_RANGES.ratio) }),
    say: () => [`${glideWing(S).ratio}:1`, '']
  },
  speed: {
    icon: 'gauge',
    short: 'Speed',
    name: 'Airspeed',
    range: WING_RANGES.speed,
    value: () => glideWing(S).speed,
    turn: steps =>
      refit({ speed: clamp(stepped(glideWing(S).speed, format().turns.wind, steps), ...WING_RANGES.speed) }),
    say: () => [format().wind(glideWing(S).speed), format().units.wind]
  },
  sink: {
    icon: 'sink',
    short: 'Sink',
    name: 'Sinking air',
    range: WING_RANGES.sink,
    value: () => glideWing(S).sink,
    turn: steps => refit({ sink: clamp(stepped(glideWing(S).sink, format().turns.climb, steps), ...WING_RANGES.sink) }),
    say: () => [glideWing(S).sink ? `−${format().climb(glideWing(S).sink)}` : '0', format().units.climb]
  },
  startHeight: {
    icon: 'glide',
    short: 'Start',
    name: 'Start altitude',
    range: GLIDE_RANGES.start,
    value: () => S.glide.startHeight,
    turn: climbSteps,
    say() {
      const { startHeight } = S.glide;
      const { height, up, units } = format();
      const ground = groundBelow();
      return [compact(ground === null ? `+${up(startHeight)}` : height(ground + startHeight)), units.height];
    }
  },
  goalHeight: {
    icon: 'flag',
    short: 'Arrival',
    name: 'Minimum arrival height',
    range: GLIDE_RANGES.goal,
    value: () => glideWing(S).goalHeight,
    turn(steps) {
      const { height, low } = format().turns;
      const goalHeight = stepped(glideWing(S).goalHeight, height, steps, low);
      refit({ goalHeight: clamp(goalHeight, ...GLIDE_RANGES.goal) });
    },
    say: () => [`+${format().up(glideWing(S).goalHeight)}`, format().units.height]
  }
};

interface FaceProps {
  readonly icon: IconName;
  readonly name: string;
  readonly value: string;
  readonly unit: string;
}
/** A longer unit does not fit beside the value. It is read aloud. */
const FITS = 4;
export const Face = ({ icon, name, value, unit }: FaceProps) => (
  <span>
    <b>
      {value}
      {unit.length <= FITS && <small>{unit}</small>}
    </b>
    <i>
      <Icon id={icon} size="xs" />
      <Word is={name} />
    </i>
  </span>
);
function DialView({ id }: { readonly id: DialId }) {
  const { icon, short, name, range, value, say } = DIALS[id];
  const [words, unit] = say();
  return (
    <div
      class="dial"
      data-slide={`dial:${id}`}
      {...asSlider({ label: name, now: Math.round(value() * 10) / 10, range, text: `${words} ${unit}` })}
    >
      <button data-act={`dial:${id},-1`} data-hold={name} aria-label={`${name}: less`} tabIndex={-1}>
        <Icon id="prev" size="xs" />
      </button>
      <Face icon={icon} name={short} value={words} unit={unit} />
      <button data-act={`dial:${id},1`} data-hold={name} aria-label={`${name}: more`} tabIndex={-1}>
        <Icon id="next" size="xs" />
      </button>
    </div>
  );
}
export const Dials = () => (
  <>
    {DIAL_IDS.map(id => (
      <DialView key={id} id={id} />
    ))}
  </>
);

slider('dial', {
  sideways: true,
  pullOnly: true,
  step: (by, id) => DIALS[named(DIAL_IDS, id)].turn(by),
  ...inSteps(DIAL_PX, (steps, id) => {
    DIALS[named(DIAL_IDS, id)].turn(steps);
    render();
  })
});
/** The height moves faster than the finger by this factor. */
const PULL = 1.5;
/** At the start of the drag: the height, m, and the scale of the picture, m per px. */
let from = 0;
let scale = 1;
slider('glide-start', {
  start({ el }) {
    from = S.glide.startHeight;
    scale = Number(el.dataset['drop']) / (el.getBoundingClientRect().height || 1);
  },
  move({ dy }) {
    startAt(from - dy * scale * PULL);
    render();
  },
  step: climbSteps
});
define({
  dial(text) {
    const [id = '', steps] = text.split(',');
    DIALS[named(DIAL_IDS, id)].turn(Number(steps));
  }
});
