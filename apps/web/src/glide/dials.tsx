/** The settings of a glide as dials, dragged sideways or tapped at the ends, and the height at the start, dragged on the picture. */
import { GLIDE_RANGES, WING_RANGES } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { define, named } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';

const DIAL_IDS = ['ratio', 'speed', 'sink', 'startHeight', 'goalHeight'] as const;
type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  readonly icon: IconName;
  readonly name: string;
  readonly value: () => number;
  readonly turn: (steps: number) => void;
  readonly say: () => readonly [value: string, unit: string];
}
const plain = (metres: number): string => format().up(metres).replace(',', '');
const refit = (change: Partial<typeof S.wing>): void => {
  S.wing = { ...S.wing, ...change };
};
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
    value: () => S.wing.ratio,
    turn: steps => refit({ ratio: clamp(S.wing.ratio + steps * 0.5, ...WING_RANGES.ratio) }),
    say: () => [`${S.wing.ratio}:1`, '']
  },
  speed: {
    icon: 'gauge',
    name: 'Airspeed',
    value: () => S.wing.speed,
    turn: steps => refit({ speed: clamp(stepped(S.wing.speed, format().turns.wind, steps), ...WING_RANGES.speed) }),
    say: () => [format().wind(S.wing.speed), format().units.wind]
  },
  sink: {
    icon: 'sink',
    name: 'Extra sink',
    value: () => S.wing.sink,
    turn: steps => refit({ sink: clamp(stepped(S.wing.sink, format().turns.climb, steps), ...WING_RANGES.sink) }),
    say: () => [S.wing.sink ? `+${format().climb(S.wing.sink)}` : '0', format().units.climb]
  },
  startHeight: {
    icon: 'top',
    name: 'Height above the ground at the start',
    value: () => S.glide.startHeight,
    turn: climbSteps,
    say: () => [`+${plain(S.glide.startHeight)}`, format().units.height]
  },
  goalHeight: {
    icon: 'flag',
    name: 'Least height at the goal',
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
  const { icon, name, value, say } = DIALS[id];
  const [words, unit] = say();
  return (
    <div
      class="dial"
      data-slide={`dial:${id}`}
      role="slider"
      tabIndex={0}
      aria-label={name}
      aria-valuenow={Math.round(value() * 10) / 10}
      aria-valuetext={`${words} ${unit}`}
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
