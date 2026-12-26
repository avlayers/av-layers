/** The sky of a launch: an hour, the day by height, or the week. It zooms with the height of the pane. */
import type { Spot } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { durations } from '@av/tokens';
import { IconButton, Segments, Svg } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { endScrub, firstBarDay, holdDays, pickDay, scrubTo, shownT, startScrub } from '../core/clockwork.ts';
import { beat, render } from '../core/frames.ts';
import { animate, isStill } from '../core/motion.ts';
import { beforeDraw } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { showDay } from '../core/navigation.ts';
import { S, SPANS } from '../core/state.ts';
import { dayOf, DAYS, hourOf, wholeHour } from '../core/time.ts';
import { slider, type Touch } from '../core/touch.ts';
import { picture } from '../paint/picture.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { cameraAt, heightAt, sky } from '../paint/sky/index.ts';
import { useBeat } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { ValuesAt } from './reading.tsx';

/* ---- the days in the picture ---- */
/** The first of the days in the picture. It stays during a drag. */
let from = 0;
function firstShown(): number {
  const day = dayOf(S.t);
  if (S.span === 1) from = day;
  else if (!S.scrub) from = clamp(day - 1, firstBarDay(), firstBarDay() + DAYS - S.span);
  return from;
}
/** Remaining offset of the picture while other days slide in, in days. */
let pan = 0;
let lastShown: number | null = null;
const isOnDays = (): boolean => S.pane === 'launch' && S.page !== null && S.span < 7 && !S.play;
beforeDraw(() => {
  const shown = firstShown();
  const moved = shown - (lastShown ?? shown);
  lastShown = shown;
  if (moved === 0 || !isOnDays() || isStill()) return;
  const start = pan - moved;
  pan = start;
  animate('spin', durations.day + durations.perDay * Math.min(3, Math.abs(moved)), share => {
    pan = start * (1 - share);
    beat();
  });
});

/* ---- a touch on the days picks the hour, and the height of the values above the picture ---- */
function pick({ x, y, el, arg }: Touch): void {
  const spot = S.site;
  if (!spot) return;
  const w = Number(arg);
  const { width, height } = el.getBoundingClientRect();
  const h = (height * w) / width;
  S.probe = heightAt(spot, clamp(y) * h, h);
  const { day, hour } = cameraAt({ zoom: unrolled().zoom, w, day: dayOf(S.t), hour: hourOf(S.t), from, pan: 0 }).whenAt(
    clamp(x * w, GUTTER, w - EDGE)
  );
  scrubTo(day, hour);
  beat();
}
slider('sky', {
  sideways: true,
  start(touch) {
    startScrub();
    pick(touch);
  },
  move: pick,
  end: endScrub
});

/* ---- a drag on the picture of the hour moves the time ---- */
const PIXELS_PER_HOUR = 26;
let start = 0;
slider('turn', {
  sideways: true,
  pullOnly: true,
  start() {
    startScrub();
    start = shownT();
  },
  move: ({ dx }) => scrubTo(dayOf(start), hourOf(start) + dx / PIXELS_PER_HOUR),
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
    showDay();
    render();
  }
});

/** The slider of the drawing at its current zoom. */
function actionOf(isDay: boolean, w: number) {
  if (!isDay) return { 'data-slide': 'turn', 'data-act': 'page:windgram', role: 'button', tabIndex: 0 } as const;
  if (S.span === 7) return { 'data-slide': 'week', role: 'group' } as const;
  return { 'data-slide': `sky:${w}`, 'data-gutter': GUTTER, role: 'group' } as const;
}
const SPAN_OPTIONS = SPANS.map(days => ({
  value: String(days),
  show: `${days}d`,
  label: `${days} ${days === 1 ? 'day' : 'days'}`
}));
/** Below this zoom only the picture of the hour is drawn. */
const CLOSED = 0.004;
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const { zoom, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art =
    zoom <= CLOSED
      ? picture(spot, whole, assess(spot, whole), { w, h: low })
      : sky(spot, { zoom, t, w, h, from: firstShown(), pan });
  const isDay = S.page !== null || isWide();
  return (
    <>
      <ValuesAt spot={spot}>
        <Segments act="span:" value={String(S.span)} options={SPAN_OPTIONS} label="Days" />
        <IconButton act="guide:windgram" icon="help" label="Symbols" />
      </ValuesAt>
      <div class="sky" data-explain="sky" data-w={w} aria-label={spot.name} {...actionOf(isDay, w)}>
        <Svg of={art} />
      </div>
    </>
  );
}
