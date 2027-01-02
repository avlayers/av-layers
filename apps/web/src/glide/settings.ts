/** The settings of a glide, with what a dial shows of each, and the height at the start, which is also dragged on the picture. */
import { compact, GLIDE_RANGES, WING_RANGES, type ValueRange } from '@av/pilot';
import { clamp, stepped } from '@av/air/math';
import { update, define, format, glideWing, named, S, type GlideSettings } from '@av/state';
import type { IconRef } from '@av/tokens/icons';
import { DIAL_PX, inSteps, rollback, slider } from '../dom/touch.ts';
import { announce, resetAnnouncement, type Say } from './announce.ts';
import { glideStart } from './start.ts';
import { paneIcons } from '@av/tokens/pane-icons';

export const DIAL_IDS = ['ratio', 'speed', 'sink', 'startHeight', 'goalHeight'] as const;
export type DialId = (typeof DIAL_IDS)[number];
interface Dial {
  /** On the dial. A long press shows the name, and labels the short one. */
  readonly icon: IconRef;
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
  update(holder, { wing: { ...glideWing(S), ...change } });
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
  const { from } = S.glide;
  if (from?.pending) update(S.glide, { from: { at: from.at, spot: from.spot } });
  update(S.glide, {
    startHeight: clamp(stepped(ground + metres, step ?? low, by, low) - ground, ...GLIDE_RANGES.start)
  });
}
function climbSteps(steps: number): void {
  const by = Math.sign(steps);
  for (let i = 0; i < Math.abs(steps); i++) {
    const { startHeight } = S.glide;
    startAt(startHeight, stepAt(by > 0 ? startHeight : startHeight - 1), by);
  }
}
export const DIALS: Readonly<Record<DialId, Dial>> = {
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
    icon: paneIcons.gauge,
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
    icon: paneIcons.flag,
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

/** The dial in words, for a screen reader. */
const spoken = (id: DialId) => () => [DIALS[id].name, ...DIALS[id].say()].filter(Boolean).join(' ');
/** A reader speaks the value of the slider that has the focus, so after its steps only the verdict follows. */
const stepSay = (): Say => (document.activeElement?.matches('[role=slider]') ? 'verdict' : 'value');
function turnDial(text: string, steps: number, say: Say): void {
  const id = named(DIAL_IDS, text);
  DIALS[id].turn(steps);
  announce(say, spoken(id));
}
function undoDial(id: string): () => void {
  if (id === 'startHeight') return rollback(S.glide, 'startHeight', 'from');
  return S.glide.wing ? rollback(S.glide, 'wing') : rollback(S, 'wing');
}
slider('dial', {
  /* the undo also forgets what was to be said, with a change just before the drag */
  snapshot(id) {
    const undo = undoDial(id);
    return () => {
      undo();
      resetAnnouncement();
    };
  },
  sideways: true,
  pullOnly: true,
  step: (by, id) => turnDial(id, by, stepSay()),
  ...inSteps(DIAL_PX, (steps, id) => turnDial(id, steps, 'value'))
});
/** The height moves faster than the finger by this factor. */
const PULL = 1.5;
/** At the start of the drag: the height, m, and the scale of the picture, m per px. */
let from = 0;
let scale = 1;
slider('glide-start', {
  snapshot: () => rollback(S.glide, 'startHeight', 'from'),
  start({ el }) {
    from = S.glide.startHeight;
    scale = Number(el.dataset['drop']) / (el.getBoundingClientRect().height || 1);
  },
  move({ dy }) {
    startAt(from - dy * scale * PULL);
  },
  step(by) {
    climbSteps(by);
    announce(stepSay(), spoken('startHeight'));
  }
});
define({
  dial(text) {
    const [id = '', steps] = text.split(',');
    turnDial(id, Number(steps), 'value');
  }
});
