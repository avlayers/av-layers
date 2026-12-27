/** The settings of a glide as dials, dragged sideways or tapped at the ends, and the height at the start, dragged on the picture. */
import { compact, GLIDE_RANGES, WING_RANGES, type ValueRange } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import { asSlider } from '@av/sky/svg';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { define, named } from '../core/run.ts';
import { glideWing, S, type GlideSettings } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { glideStart } from './start.ts';

const DIAL_IDS = ['ratio', 'speed', 'sink', 'startHeight', 'goalHeight'] as const;
type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  /** On the dial, and in full for screen readers. */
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
/** Zero of the altitude at the start: the ground, or with altitudes above the sea the sea, m above the sea. */
const zero = (): number => (S.above ? 0 : (glideStart()?.ground ?? 0));
/** Steps of the height at the start, m: larger ones higher up. */
const smallStep = (): number => format().turns.height / 5;
function stepAt(metres: number): number {
  const { height } = format().turns;
  if (metres < 100) return smallStep();
  return metres < 500 ? height : 2 * height;
}
/** Sets the height above the ground, in round numbers of the altitude. */
function startAt(metres: number, step = smallStep(), by = 0): void {
  S.glide.startHeight = clamp(stepped(zero() + metres, step, by) - zero(), ...GLIDE_RANGES.start);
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
    short: 'Ratio',
    name: 'Glide ratio',
    range: WING_RANGES.ratio,
    value: () => glideWing(S).ratio,
    turn: steps => refit({ ratio: clamp(glideWing(S).ratio + steps * 0.5, ...WING_RANGES.ratio) }),
    say: () => [`${glideWing(S).ratio}:1`, '']
  },
  speed: {
    short: 'Speed',
    name: 'Airspeed',
    range: WING_RANGES.speed,
    value: () => glideWing(S).speed,
    turn: steps =>
      refit({ speed: clamp(stepped(glideWing(S).speed, format().turns.wind, steps), ...WING_RANGES.speed) }),
    say: () => [format().wind(glideWing(S).speed), format().units.wind]
  },
  sink: {
    short: 'Sink',
    name: 'Sinking air',
    range: WING_RANGES.sink,
    value: () => glideWing(S).sink,
    turn: steps => refit({ sink: clamp(stepped(glideWing(S).sink, format().turns.climb, steps), ...WING_RANGES.sink) }),
    say: () => [glideWing(S).sink ? `+${format().climb(glideWing(S).sink)}` : '0', format().units.climb]
  },
  startHeight: {
    short: 'Start',
    name: 'Start altitude',
    range: GLIDE_RANGES.start,
    value: () => S.glide.startHeight,
    turn: climbSteps,
    say() {
      const { startHeight } = S.glide;
      const { height, up, units } = format();
      return [compact(S.above ? `+${up(startHeight)}` : height(zero() + startHeight)), units.height];
    }
  },
  goalHeight: {
    short: 'Arrival',
    name: 'Minimum arrival height',
    range: GLIDE_RANGES.goal,
    value: () => glideWing(S).goalHeight,
    turn(steps) {
      const goalHeight = stepped(glideWing(S).goalHeight, format().turns.height, steps);
      refit({ goalHeight: clamp(goalHeight, ...GLIDE_RANGES.goal) });
    },
    say: () => [`+${format().up(glideWing(S).goalHeight)}`, format().units.height]
  }
};

interface FaceProps {
  readonly name: string;
  readonly value: string;
  readonly unit: string;
}
/** A longer unit does not fit beside the value. It is read aloud. */
const FITS = 4;
export const Face = ({ name, value, unit }: FaceProps) => (
  <span>
    <b>
      {value}
      {unit.length <= FITS && <small>{unit}</small>}
    </b>
    <i>{name}</i>
  </span>
);
function DialView({ id }: { readonly id: DialId }) {
  const { short, name, range, value, say } = DIALS[id];
  const [words, unit] = say();
  return (
    <div
      class="dial"
      data-slide={`dial:${id}`}
      {...asSlider({ label: name, now: Math.round(value() * 10) / 10, range, text: `${words} ${unit}` })}
    >
      <button data-act={`dial:${id},-1`} data-hold="" aria-label={`${name}: less`} tabIndex={-1}>
        <Icon id="prev" size="xs" />
      </button>
      <Face name={short} value={words} unit={unit} />
      <button data-act={`dial:${id},1`} data-hold="" aria-label={`${name}: more`} tabIndex={-1}>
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

/** Distance of a drag for one step, px. */
const STEP_PX = 10;
/** Steps since the start of the drag. */
let turned = 0;
slider('dial', {
  sideways: true,
  pullOnly: true,
  step: (by, id) => DIALS[named(DIAL_IDS, id)].turn(by),
  start() {
    turned = 0;
  },
  move({ dx, arg }) {
    const steps = Math.trunc(dx / STEP_PX);
    if (steps === turned) return;
    DIALS[named(DIAL_IDS, arg)].turn(steps - turned);
    turned = steps;
    render();
  }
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
