/** The sky of a launch: an hour, the day by height, or three days. It zooms with the height of the pane. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Spot } from '@av/pilot';
import { NO_DATA, type Air } from '@av/air';
import { nowGeo } from '@av/sky';
import { clamp, mix } from '@av/air/math';
import { durations } from '@av/tokens';
import { IconButton, Svg, Toggle } from '@av/ui';
import { assess } from '../core/assessment.ts';
import { endScrub, firstBarDay, scrubTo, shownT, startScrub } from '../core/clockwork.ts';
import { beat } from '../core/frames.ts';
import { animate, isStill } from '../core/motion.ts';
import { beforeDraw } from '../core/run.ts';
import { isWide, paneWidth } from '../core/size.ts';
import { S } from '../core/state.ts';
import { dayOf, DAYS, hourOf, wholeHour } from '../core/time.ts';
import { explain, slider, type Touch } from '../core/touch.ts';
import { picture } from '../paint/picture.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { EDGE, GUTTER } from '../paint/sheet.ts';
import { cameraAt, heightAt, sky, touchedAt, type Change, type Shown, type Strip } from '../paint/sky/index.ts';
import { useBeat, type Within } from '../parts/hooks.ts';
import { pictureHeight, unrolled } from '../parts/pane/index.ts';
import { explainedAt } from './finding.ts';
import { partAt, partText } from './parts.ts';
import { ValuesAt, type Moment } from './reading.tsx';

/* ---- the days in the picture ---- */
let shown: Shown = { from: 0, span: 1 };
/** The days of the state. They stay during a drag, and while the open one is among them. */
function daysNow(): Shown {
  const { span } = S;
  const day = dayOf(S.t);
  if (span === 1) return { from: day, span };
  if (span !== shown.span) return { from: clamp(day - 1, firstBarDay(), firstBarDay() + DAYS - span), span };
  return S.scrub ? shown : { from: clamp(shown.from, day - span + 1, day), span };
}
/** While other days come in. */
let change: Change | null = null;
const isOnDays = (): boolean => S.page !== null || isWide();
/** Whether the days were in the picture at the last draw. */
let wereShown = false;
beforeDraw(() => {
  const last = shown;
  shown = daysNow();
  const canMove = wereShown;
  wereShown = S.pane === 'launch' && isOnDays() && !S.play;
  if (!canMove || !wereShown || isStill() || (last.from === shown.from && last.span === shown.span)) return;
  const from = change ? mix(change.before.from, last.from, change.share) : last.from;
  const before = { ...last, from };
  change = { before, share: 0 };
  animate('spin', durations.day + durations.perDay * Math.min(3, Math.abs(shown.from - from)), share => {
    change = share < 1 ? { before, share } : null;
    beat('page');
  });
});
/** Moves the days of a drawing, which stays the same meanwhile. Their names appear when they have their width. */
function moveDays(el: HTMLElement, strip: Strip | null): void {
  for (const days of el.querySelectorAll<SVGGElement>('.sky-days, .sky-names')) {
    days.style.transform = strip ? `translateX(${strip.x}px) scaleX(${strip.scale})` : '';
    if (days.matches('.sky-names')) days.style.opacity = strip ? String(1 - 2 * Math.abs(strip.scale - 1)) : '';
  }
}

/* ---- a touch on the days picks the hour, and the height of the values above the picture ---- */
/** The time at a position in the picture, px. */
const whenAt = (x: number, w: number) =>
  cameraAt({ open: unrolled().open, shown, w, day: dayOf(S.t), hour: hourOf(S.t) }).whenAt(clamp(x, GUTTER, w - EDGE));
/** The hour and the height at a position in the picture. */
function placeIn(spot: Spot, { x, y }: Within, el: HTMLElement) {
  const w = Number(el.dataset['w']);
  const { width, height } = el.getBoundingClientRect();
  const h = (height * w) / width;
  return { ...whenAt(x * w, w), z: touchedAt(spot, clamp(y) * h, h) };
}
function pick(touch: Touch): void {
  if (!S.site) return;
  const { day, hour, z } = placeIn(S.site, touch, touch.el);
  S.probe = z;
  scrubTo(day, hour);
  beat();
}
/** The picture of an hour has no such place. */
function pointedAt(spot: Spot, at: Within, el: HTMLElement): Moment | null {
  if (isClosed()) return null;
  const { day, hour, z } = placeIn(spot, at, el);
  return { t: day * 24 + hour, z };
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

/** The slider of the drawing. */
function actionOf() {
  if (!isOnDays())
    return { 'data-slide': 'turn', 'data-act': `page:${S.lastPage}`, role: 'button', tabIndex: 0 } as const;
  return { 'data-slide': 'sky', 'data-gutter': GUTTER, role: 'group' } as const;
}
/** Up to here only the picture of the hour is drawn. */
const CLOSED = 0.004;
const isClosed = (): boolean => unrolled().open <= CLOSED;
export function Sky({ spot, w }: { readonly spot: Spot; readonly w: number }) {
  useBeat();
  const el = useRef<HTMLDivElement>(null);
  const { open, h } = unrolled();
  const t = shownT();
  const low = pictureHeight();
  const whole = wholeHour(t);
  const art = isClosed()
    ? { still: picture(spot, whole, assess(spot, whole), { w, h: low }), now: '', label: null, strip: null }
    : sky(spot, { open, t, w, h, shown, change });
  useLayoutEffect(() => {
    moveDays(el.current!, art.strip);
    if (!art.label) return;
    const svg = el.current!.querySelector('.sky-art');
    if (svg && svg.getAttribute('aria-label') !== art.label) svg.setAttribute('aria-label', art.label);
  });
  return (
    <>
      <ValuesAt spot={spot} chart={el} read={(at, chart) => pointedAt(spot, at, chart)}>
        <Toggle act={`span:${S.span === 3 ? 1 : 3}`} label="3 days" on={S.span === 3}>
          3 days
        </Toggle>
        <IconButton act="guide:windgram" icon="help" label="Symbols" word="" />
      </ValuesAt>
      <div class="sky" ref={el} data-explain="sky" data-w={w} aria-label={spot.name} {...actionOf()}>
        <Svg of={art.still} />
        <Svg of={art.now} />
      </div>
    </>
  );
}

/** The height at a position in the picture of the hour, which has its own scale. */
function heightInPicture(spot: Spot, air: Air, y: number, h: number): number {
  const geo = nowGeo(placeOf(spot), air, paneWidth(), h);
  const floor = geo.y(geo.lo);
  const perMetre = (floor - geo.y(geo.lo + 100)) / 100;
  return geo.lo + (floor - y) / perMetre;
}
/** What is at a position in the picture: of the hour, or of the days at their own hours. */
explain('sky', (clientX, clientY, el) => {
  const spot = S.site;
  if (!spot) return '';
  const now = wholeHour(S.t);
  const part = partAt(el, clientX, clientY);
  if (part) return partText(part, spot, now) ?? NO_DATA;
  const isHour = isClosed();
  if (spot.flat && isHour) return '';
  const box = el.getBoundingClientRect();
  const w = Number(el.dataset['w']) || paneWidth();
  const scale = box.width / w;
  const [x, y, h] = [(clientX - box.left) / scale, (clientY - box.top) / scale, box.height / scale];
  const { day, hour } = isHour ? { day: dayOf(now), hour: hourOf(now) } : whenAt(x, w);
  const z = isHour ? heightInPicture(spot, airOf(spot, now), y, h) : heightAt(spot, y, h);
  return explainedAt(spot, day, hour, z);
});
