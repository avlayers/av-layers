/** A touch on the sky of a launch: the hour and the height it picks, and what is there. */
import type { Spot } from '@av/pilot';
import { NO_DATA, type Air } from '@av/air';
import { nowGeo } from '@av/sky';
import { clamp } from '@av/air/math';
import { update, beat, dayOf, endScrub, hourOf, paneWidth, S, scrubTo, shownT, startScrub, wholeHour } from '@av/state';
import { cameraAt, EDGE, explainedAt, GUTTER, heightAt, touchedAt } from '@av/charts';
import { explain, rollback, slider, type Touch } from '../dom/touch.ts';
import { airOf, placeOf } from '../paint/place.ts';
import { viewOf } from '../paint/view.ts';
import type { Within } from '../parts/hooks.ts';
import { unrolled } from '../parts/pane/index.ts';
import { partAt, partText } from './parts.ts';
import type { Moment } from './reading.tsx';
import { daysInPicture } from './skydays.ts';

/** Up to here only the picture of the hour is drawn. */
const CLOSED = 0.004;
export const isClosed = (): boolean => unrolled().open <= CLOSED;

/* ---- a touch on the days picks the hour, and the height of the values above the picture ---- */
/** The time at a position in the picture, px. */
const whenAt = (spot: Spot, x: number, w: number) =>
  cameraAt(viewOf(spot), {
    open: unrolled().open,
    shown: daysInPicture().shown,
    w,
    day: dayOf(S.t),
    hour: hourOf(S.t)
  }).whenAt(clamp(x, GUTTER, w - EDGE));
/** The hour and the height at a position in the picture. */
function placeIn(spot: Spot, { x, y }: Within, el: HTMLElement) {
  const w = Number(el.dataset['w']);
  const { width, height } = el.getBoundingClientRect();
  const h = (height * w) / width;
  return { ...whenAt(spot, x * w, w), z: touchedAt(viewOf(spot), clamp(y) * h, h) };
}
function pick(touch: Touch): void {
  if (!S.site) return;
  const { day, hour, z } = placeIn(S.site, touch, touch.el);
  update(S, { probe: z }, beat);
  scrubTo(day, hour);
}
/** The picture of an hour has no such place. */
export function pointedAt(spot: Spot, at: Within, el: HTMLElement): Moment | null {
  if (isClosed()) return null;
  const { day, hour, z } = placeIn(spot, at, el);
  return { t: day * 24 + hour, z };
}
slider('sky', {
  snapshot: () => rollback(S, 't', 'probe'),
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
  snapshot: () => rollback(S, 't'),
  sideways: true,
  pullOnly: true,
  start() {
    startScrub();
    start = shownT();
  },
  move: ({ dx }) => scrubTo(dayOf(start), hourOf(start) + dx / PIXELS_PER_HOUR),
  end: endScrub
});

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
  const { day, hour } = isHour ? { day: dayOf(now), hour: hourOf(now) } : whenAt(spot, x, w);
  const z = isHour ? heightInPicture(spot, airOf(spot, now), y, h) : heightAt(viewOf(spot), y, h);
  return explainedAt(viewOf(spot), day, hour, z);
});
