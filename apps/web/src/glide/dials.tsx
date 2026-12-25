/** The settings of a glide as dials, dragged sideways or tapped at the ends, and the height at the start, dragged on the picture. */
import { compact, GLIDE_RANGES, WING_RANGES, type ValueRange, type Wing } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import { asSlider } from '@av/sky/svg';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { define, named } from '../core/run.ts';
import { glideWing, S } from '../core/state.ts';
import { slider } from '../core/touch.ts';

const DIAL_IDS = ['ratio', 'speed', 'sink', 'startHeight', 'goalHeight'] as const;
type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  readonly icon: IconName;
  readonly name: string;
  readonly range: ValueRange;
  readonly value: () => number;
  readonly turn: (steps: number) => void;
  readonly say: () => readonly [value: string, unit: string];
}
const plain = (metres: number): string => compact(format().up(metres));
/** Changes the wing of the glide. The one of a link does not replace the wing of the pilot. */
export function refit(change: Partial<Wing>): void {
  const holder = S.glide.wing ? S.glide : S;
  holder.wing = { ...glideWing(S), ...change };
}
/** Steps of the height at the start, m: larger ones higher up. */
const smallStep = (): number => format().turns.height / 5;
function stepAt(metres: number): number {
  const { height } = format().turns;
  if (metres < 100) return smallStep();
  return metres < 500 ? height : 2 * height;
}
const startAt = (metres: number): void => {
  S.glide.startHeight = clamp(stepped(metres, smallStep(), 0), ...GLIDE_RANGES.start);
};
function climbSteps(steps: number): void {
  let metres = S.glide.startHeight;
  for (let i = 0; i < Math.abs(steps); i++) metres += steps > 0 ? stepAt(metres) : -stepAt(metres - 1);
  startAt(metres);
}
const DIALS: Readonly<Record<DialId, Dial>> = {
  ratio: {
    icon: 'ang',
    name: 'Glide ratio in still air',
    range: WING_RANGES.ratio,
    value: () => glideWing(S).ratio,
    turn: steps => refit({ ratio: clamp(glideWing(S).ratio + steps * 0.5, ...WING_RANGES.ratio) }),
    say: () => [`${glideWing(S).ratio}:1`, '']
  },
  speed: {
    icon: 'gauge',
    name: 'Airspeed',
    range: WING_RANGES.speed,
    value: () => glideWing(S).speed,
    turn: steps =>
      refit({ speed: clamp(stepped(glideWing(S).speed, format().turns.wind, steps), ...WING_RANGES.speed) }),
    say: () => [format().wind(glideWing(S).speed), format().units.wind]
  },
  sink: {
    icon: 'sink',
    name: 'Extra sink',
    range: WING_RANGES.sink,
    value: () => glideWing(S).sink,
    turn: steps => refit({ sink: clamp(stepped(glideWing(S).sink, format().turns.climb, steps), ...WING_RANGES.sink) }),
    say: () => [glideWing(S).sink ? `+${format().climb(glideWing(S).sink)}` : '0', format().units.climb]
  },
  startHeight: {
    icon: 'top',
    name: 'Height above the ground at the start',
    range: GLIDE_RANGES.start,
    value: () => S.glide.startHeight,
    turn: climbSteps,
    say: () => [`+${plain(S.glide.startHeight)}`, format().units.height]
  },
  goalHeight: {
    icon: 'flag',
    name: 'Height to spare at the goal',
    range: GLIDE_RANGES.goal,
    value: () => S.glide.goalHeight,
    turn(steps) {
      S.glide.goalHeight = clamp(stepped(S.glide.goalHeight, format().turns.height, steps), ...GLIDE_RANGES.goal);
    },
    say: () => [`+${plain(S.glide.goalHeight)}`, format().units.height]
  }
};

interface FaceProps {
  readonly icon: IconName;
  readonly value: string;
  readonly unit: string;
}
export const Face = ({ icon, value, unit }: FaceProps) => (
  <span>
    <b>{value}</b>
    <i>
      <Icon id={icon} size="sm" />
      {unit && <small>{unit}</small>}
    </i>
  </span>
);
/** A longer unit does not fit between the ends of a dial. It is on the wind button, and read aloud. */
const SHORT = 2;
function DialView({ id }: { readonly id: DialId }) {
  const { icon, name, range, value, say } = DIALS[id];
  const [words, unit] = say();
  return (
    <div
      class="dial"
      data-slide={`dial:${id}`}
      {...asSlider({ label: name, now: Math.round(value() * 10) / 10, range, text: `${words} ${unit}` })}
    >
      <button data-act={`dial:${id},-1`} aria-label={`${name}: less`} tabIndex={-1}>
        <Icon id="prev" size="xs" />
      </button>
      <Face icon={icon} value={words} unit={unit.length > SHORT ? '' : unit} />
      <button data-act={`dial:${id},1`} aria-label={`${name}: more`} tabIndex={-1}>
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
