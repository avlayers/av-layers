/** Numbers of a glide as dials: drag one sideways or tap its ends. And the start, pulled up and down on the picture. */
import { kmh } from '@av/pilot';
import { clamp, stepped } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { render } from '../core/frames.ts';
import { define, named } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { U } from '../core/world.ts';

const DIAL_IDS = ['ratio', 'speed', 'sink', 'extra', 'spare'] as const;
type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  readonly icon: IconName;
  readonly name: string;
  readonly value: () => number;
  readonly turn: (steps: number) => void;
  readonly say: () => readonly [value: string, unit: string];
}
const plain = (metres: number): string => U().up(metres).replace(',', '');
const refit = (change: Partial<typeof S.wing>): void => {
  S.wing = { ...S.wing, ...change };
};
/** Heights to start from, above the ground, m. */
const HIGHEST = 3000;
/** Small steps near the ground, larger ones higher up, m. */
const smallStep = (): number => U().turns.height / 5;
function stepAt(metres: number): number {
  const { height } = U().turns;
  if (metres < 100) return smallStep();
  return metres < 500 ? height : 2 * height;
}
const startAt = (metres: number): void => {
  S.glide.extra = clamp(stepped(metres, smallStep(), 0), 0, HIGHEST);
};
function climbSteps(steps: number): void {
  let metres = S.glide.extra;
  for (let i = 0; i < Math.abs(steps); i++) metres += steps > 0 ? stepAt(metres) : -stepAt(metres - 1);
  startAt(metres);
}
const DIALS: Readonly<Record<DialId, Dial>> = {
  ratio: {
    icon: 'ang',
    name: 'Glide of the wing in still air',
    value: () => S.wing.ratio,
    turn: steps => refit({ ratio: clamp(S.wing.ratio + steps * 0.5, 4, 16) }),
    say: () => [`${S.wing.ratio}:1`, '']
  },
  speed: {
    icon: 'gauge',
    name: 'Airspeed',
    value: () => S.wing.speed,
    turn: steps => refit({ speed: clamp(stepped(S.wing.speed, U().turns.wind, steps), kmh(20), kmh(60)) }),
    say: () => [U().wind(S.wing.speed), U().units.wind]
  },
  sink: {
    icon: 'sink',
    name: 'Extra sink on the way',
    value: () => S.wing.sink,
    turn: steps => refit({ sink: clamp(stepped(S.wing.sink, U().turns.climb, steps), 0, 1.5) }),
    say: () => [S.wing.sink ? `+${U().climb(S.wing.sink)}` : '0', U().units.climb]
  },
  extra: {
    icon: 'top',
    name: 'Start this high above the ground',
    value: () => S.glide.extra,
    turn: climbSteps,
    say: () => [`+${plain(S.glide.extra)}`, U().units.height]
  },
  spare: {
    icon: 'flag',
    name: 'Arrive at least this high',
    value: () => S.glide.spare,
    turn(steps) {
      S.glide.spare = clamp(stepped(S.glide.spare, U().turns.height, steps), 0, 750);
    },
    say: () => [`+${plain(S.glide.spare)}`, U().units.height]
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
      <Icon id={icon} size={16} weight={2.4} />
      {unit && <small>{unit}</small>}
    </i>
  </span>
);
/** Letters of a unit between the ends of a dial. A longer one is read aloud, and stands on the button of the wind. */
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
        <Icon id="prev" size={15} weight={2.8} />
      </button>
      <Face icon={icon} value={words} unit={unit.length > SHORT ? '' : unit} />
      <button data-act={`dial:${id},1`} aria-label={`${name}: more`} tabIndex={-1}>
        <Icon id="next" size={15} weight={2.8} />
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

/** A finger turns a dial by one step for each of these, px. */
const STEP_PX = 10;
/** Steps turned since the finger came down. */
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
/** The way of the finger is the way of the height, a little faster. */
const PULL = 1.5;
/** Height the start had when the finger came down, m, and the metres in one pixel of the picture then. */
let from = 0;
let scale = 1;
slider('glide-start', {
  start({ el }) {
    from = S.glide.extra;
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
