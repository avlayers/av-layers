/** The drawing of a launch that unrolls: this hour, the day by height, the whole week. It follows the thumb on the pane, frame by frame. */
import type { Spot } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { Svg } from '@av/ui';
import { beat } from '../core/beat.ts';
import { setDay, shownT, toward } from '../core/clockwork.ts';
import { animate, calm } from '../core/motion.ts';
import { beforeDraw, render } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, firstDay, heldToDay, hourOf, wholeHour } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { look } from '../core/world.ts';
import { liveTag } from '../live/marks.ts';
import { endScrub, hoursOn, startScrub, timeUnder, turnTo } from '../paint/chart.ts';
import { picture } from '../paint/picture.ts';
import { heightAt, sky } from '../paint/sky/index.ts';
import { GUTTER } from '../paint/text.ts';
import { useBeat } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { pointAt } from './reading.tsx';

/* ---- a day slides in from the side it lies on ---- */
const SLIDE_MS = 300;
const PER_DAY_MS = 60;
/** Days the paper still has to move. */
let pan = 0;
let lastDay: number | null = null;
const isOnDay = (): boolean => S.pane === 'launch' && S.page !== null && !S.week && !S.play;
beforeDraw(() => {
  const day = dayOf(S.t);
  const moved = day - (lastDay ?? day);
  lastDay = day;
  if (moved === 0 || !isOnDay() || calm()) return;
  const start = pan - moved;
  pan = start;
  animate('spin', SLIDE_MS + PER_DAY_MS * Math.min(3, Math.abs(moved)), share => {
    pan = start * (1 - share);
    beat();
  });
});

/* ---- on the day a finger picks the hour and reads the height ---- */
/** A finger this far outside the drawing no longer reads it, px. */
const OUTSIDE = { above: 30, below: 60 };
/** The ring stays this far inside the drawing, px. */
const INSIDE = { top: 2, bottom: 9 };
function read({ el, arg, y: down, clientX, clientY }: Touch, t: number): void {
  const spot = S.site;
  if (!spot) return;
  const w = Number(arg);
  const box = el.getBoundingClientRect();
  const scale = box.width / w;
  const h = box.height / scale;
  const y = down * h;
  if (y < -OUTSIDE.above || y > h + OUTSIDE.below) {
    pointAt(null);
    return;
  }
  const x = hoursOn(w).at(hourOf(t));
  pointAt({
    spot,
    t,
    z: heightAt(spot, y, h),
    finger: [clientX, clientY],
    ring: [box.left + x * scale, box.top + clamp(y, INSIDE.top, h - INSIDE.bottom) * scale]
  });
}
function pick(touch: Touch): void {
  const time = timeUnder(touch.x, Number(touch.arg));
  turnTo(time);
  read(touch, time.whole);
  beat();
}
slider('sky', {
  sideways: true,
  start(touch) {
    startScrub();
    pick(touch);
  },
  move: pick,
  end() {
    pointAt(null);
    endScrub();
  }
});

/* ---- on the picture it turns the clock ---- */
const PIXELS_PER_HOUR = 26;
let from = 0;
slider('turn', {
  sideways: true,
  pullOnly: true,
  start() {
    startScrub();
    from = shownT();
  },
  move({ dx }) {
    const midnight = dayOf(from) * 24;
    const between = midnight + heldToDay(from - midnight + dx / PIXELS_PER_HOUR);
    toward(between);
    const whole = Math.round(between);
    if (whole === S.t) return;
    S.t = whole;
    render();
  },
  end: endScrub
});

/* ---- on the week it picks the day ---- */
/** Day at the left of the week when the finger came down. */
let first = 0;
function pickDay({ x }: Touch): void {
  const day = first + Math.floor(clamp(x, 0, 0.999) * DAYS);
  if (day === dayOf(S.t)) return;
  setDay(day);
  render();
}
slider('week', {
  sideways: true,
  start(touch) {
    first = firstDay(dayOf(S.t));
    pickDay(touch);
  },
  move: pickDay,
  end() {
    S.week = false;
    render();
  }
});

/** What a finger does on the drawing, for what it shows. */
function doesOf(isDay: boolean, w: number) {
  if (!isDay) return { 'data-slide': 'turn', 'data-act': 'page:sky', role: 'button', tabIndex: 0 } as const;
  if (S.week) return { 'data-slide': 'week', role: 'group' } as const;
  return { 'data-slide': `sky:${w}`, 'data-gutter': GUTTER, role: 'group' } as const;
}
/** Below this the pane rests on the picture of the hour. */
const CLOSED = 0.004;
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const { zoom, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art =
    zoom <= CLOSED
      ? picture(spot, whole, look(spot, whole), { w, h: low, over: liveTag(spot, w, low) })
      : sky(spot, { zoom, t, w, h, pan });
  const isDay = S.page !== null || isWide();
  return (
    <div class="sky" data-explain="sky" data-w={w} aria-label={spot.name} {...doesOf(isDay, w)}>
      <Svg of={art} />
    </div>
  );
}
