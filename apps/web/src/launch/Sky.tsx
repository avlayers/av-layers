/** The sky of a launch: an hour, the day by height, or the week. It zooms with the height of the pane. */
import type { Spot } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { durations } from '@av/tokens';
import { Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { endScrub, holdDays, pickDay, scrubTo, shownT, startScrub } from '../core/clockwork.ts';
import { beat, render } from '../core/frames.ts';
import { animate, isStill } from '../core/motion.ts';
import { beforeDraw } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { hoursOn, hourUnder } from '../paint/chart.ts';
import { picture } from '../paint/picture.ts';
import { GUTTER } from '../paint/sheet.ts';
import { airOfDay } from '../paint/place.ts';
import { heightAt, sky } from '../paint/sky/index.ts';
import { useBeat } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { pointAt } from '../parts/Reading.tsx';
import { AirValues } from './reading.tsx';

/* ---- a new day slides in ---- */
/** Remaining offset of the drawing, in days. */
let pan = 0;
let lastDay: number | null = null;
const isOnDay = (): boolean => S.pane === 'launch' && S.page !== null && !S.week && !S.play;
beforeDraw(() => {
  const day = dayOf(S.t);
  const moved = day - (lastDay ?? day);
  lastDay = day;
  if (moved === 0 || !isOnDay() || isStill()) return;
  const start = pan - moved;
  pan = start;
  animate('spin', durations.day + durations.perDay * Math.min(3, Math.abs(moved)), share => {
    pan = start * (1 - share);
    beat();
  });
});

/* ---- a drag on the day picks the hour and shows the values at the height of the finger ---- */
/** Farther outside of the drawing than this there are no values, px. */
const OUTSIDE = { above: 30, below: 60 };
/** Least distance of the ring from the edges of the drawing, px. */
const INSIDE = { top: 2, bottom: 9 };
function read({ el, arg, y: down, clientX, clientY }: Touch): void {
  const spot = S.site;
  if (!spot) return;
  const { t } = S;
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
  const z = heightAt(spot, y, h);
  pointAt({
    finger: [clientX, clientY],
    ring: [box.left + x * scale, box.top + clamp(y, INSIDE.top, h - INSIDE.bottom) * scale],
    values: () => <AirValues day={airOfDay(spot, dayOf(t))} hour={hourOf(t)} z={z} spot={spot} />
  });
}
function pick(touch: Touch): void {
  scrubTo(dayOf(S.t), hourUnder(touch.x, Number(touch.arg)));
  read(touch);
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

/* ---- a drag on the picture of the hour moves the time ---- */
const PIXELS_PER_HOUR = 26;
let from = 0;
slider('turn', {
  sideways: true,
  pullOnly: true,
  start() {
    startScrub();
    from = shownT();
  },
  move: ({ dx }) => scrubTo(dayOf(from), hourOf(from) + dx / PIXELS_PER_HOUR),
  end: endScrub
});

/* ---- a touch on the week picks a day ---- */
slider('week', {
  sideways: true,
  start(touch) {
    holdDays(true);
    pickDay(touch.x);
  },
  move: ({ x }) => pickDay(x),
  end() {
    holdDays(false);
    S.week = false;
    render();
  }
});

/** The slider of the drawing at its current zoom. */
function actionOf(isDay: boolean, w: number) {
  if (!isDay) return { 'data-slide': 'turn', 'data-act': 'page:windgram', role: 'button', tabIndex: 0 } as const;
  if (S.week) return { 'data-slide': 'week', role: 'group' } as const;
  return { 'data-slide': `sky:${w}`, 'data-gutter': GUTTER, role: 'group' } as const;
}
/** Below this zoom only the picture of the hour is drawn. */
const CLOSED = 0.004;
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const { zoom, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art =
    zoom <= CLOSED ? picture(spot, whole, assess(spot, whole), { w, h: low }) : sky(spot, { zoom, t, w, h, pan });
  const isDay = S.page !== null || isWide();
  return (
    <div class="sky" data-explain="sky" data-w={w} aria-label={spot.name} {...actionOf(isDay, w)}>
      <Svg of={art} />
    </div>
  );
}
