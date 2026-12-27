/**
 * The sky over a launch at three zoom levels of one drawing: an hour, the day by height, three days. @av/sky draws the weather. This folder
 * adds the hill, the scale of heights and everything along the time line. What moves with the time is a small drawing of its own over the
 * large one, which stays while the hours are dragged.
 */
import { callText, type Spot } from '@av/pilot';
import { nowGeo } from '@av/sky';
import { clamp, mix, smoothstep } from '@av/sky/math';
import { clipShape, drawing, group, placed, rect } from '@av/sky/svg';
import { assess } from '../../core/assessment.ts';
import { dayLabel } from '../../core/clock.ts';
import { format } from '../../core/format.ts';
import { dayOf, hourOf, wholeHour } from '../../core/time.ts';
import { momentOf } from '../moment.ts';
import { pictureArt } from '../picture.ts';
import { airOf, placeOf } from '../place.ts';
import { EDGE, GUTTER, PICTURE_H, skySheet } from '../sheet.ts';
import { axis, axisButton, launchLine } from './axis.ts';
import { cameraAt, type Camera, type Shot } from './camera.ts';
import { days } from './days.ts';
import { hill, hillSigns } from './hill.ts';
import { ladder } from './ladder.ts';
import { cursor, dayRows, daysMarks, dayWinds, lineAt, sideAt } from './marks.ts';
import { paperOf, type Paper } from './paper.ts';
import { roofs } from './roofs.ts';
import { ZOOM } from './zoom.ts';

export { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
export { heightAt, paperOf, peakOf, scaleOf, windHeights } from './paper.ts';
export { axisButton } from './axis.ts';
export { cameraAt } from './camera.ts';

interface SkyView extends Omit<Shot, 'day' | 'hour'> {
  readonly t: number;
  /** Height of the day and of the days. */
  readonly h: number;
}
/** Prefix of the ids of gradients and patterns. */
const ID = 'ky';
const fade = (shown: number, art: string): string => (shown > 0 ? group('shown', art, { shown }) : '');

/** The days appear while the picture opens, beside the gutter. */
function weather(paper: Paper, camera: Camera, isStill: boolean): string {
  const { w, h } = paper;
  const { zoom } = camera;
  const opened = smoothstep(0.4, 1, zoom);
  const gutter = (GUTTER - 1) * opened;
  const width = w - gutter - EDGE * opened;
  const clipped = group('', days(paper, camera, ID, isStill), { clip: `${ID}c` });
  return (
    skySheet(`${ID}b`, w, h) +
    clipShape(`${ID}c`, rect('', { x: gutter, width, height: h })) +
    fade(smoothstep(0.04, 0.42, zoom), clipped)
  );
}
/** The picture of the hour fades while it opens into the day. */
function fading({ spot, w, h }: Paper, t: number, zoom: number): string {
  if (zoom >= 0.5) return '';
  const art = pictureArt(spot, t, assess(spot, t), { w, h: PICTURE_H, id: `o${spot.id}` });
  return fade(1 - smoothstep(0, 0.3, zoom), placed({ y: h - PICTURE_H }, art));
}
type Layer = readonly [shown: number, art: string];
const faded = (layers: readonly Layer[]): string => layers.map(([shown, art]) => fade(shown, art)).join('');
/** From this zoom on the lines and numbers show, and between the others the marks of the day and of the three days fade into each other. */
const openedAt = (zoom: number): number => smoothstep(0.4, 0.85, zoom);
const isDayAt = (zoom: number): number => openedAt(zoom) * (1 - smoothstep(1.1, 1.6, zoom));
/** While a day slides in, it has no marks, and the time line is at its final position. */
const isSliding = ({ zoom, pan }: Shot): boolean => pan !== 0 && zoom <= ZOOM.day;
/** Lines, numbers and marks on the weather. */
function marks(paper: Paper, camera: Camera, shot: Shot): string {
  const { zoom } = shot;
  const hasDay = zoom < 1.6 && !isSliding(shot);
  return (
    faded([
      [smoothstep(0.35, 0.95, zoom), axis(paper, GUTTER) + launchLine(paper, GUTTER + 2)],
      [openedAt(zoom), roofs(paper)],
      [isDayAt(zoom), hasDay ? dayWinds(paper, camera, ID, shot) : ''],
      [smoothstep(1.4, ZOOM.days, zoom), zoom > 1.4 ? daysMarks(paper, camera, ID) : '']
    ]) + (zoom > 0.98 && !paper.spot.flat ? axisButton(paper, GUTTER - 3) : '')
  );
}
/** The time line, and what is above it: the rows of the day, and the values of the hour. */
function lineOfNow(paper: Paper, camera: Camera, shot: Shot, t: number): string {
  const { zoom, day, hour, pan } = shot;
  const moment = momentOf(paper.spot, t);
  const x = camera.xOf(day)(hour) + (isSliding(shot) ? pan * (camera.wide + camera.night) : 0);
  const values = (): string => dayRows(paper, camera, day) + ladder(paper, { x, side: sideAt(hour), t, now: moment });
  return faded([
    [openedAt(zoom), lineAt(paper, x)],
    [isDayAt(zoom), zoom < 1.6 && !isSliding(shot) ? values() : ''],
    [openedAt(zoom), hillSigns(paper, moment.wind) + cursor(paper, x)]
  ]);
}

/** The drawing, and what moves with the time over it. */
interface SkyArt {
  readonly still: string;
  readonly now: string;
}
export function sky(spot: Spot, { t, h: full, ...view }: SkyView): SkyArt {
  const { zoom, w, pan } = view;
  const [day, whole] = [dayOf(t), wholeHour(t)];
  const shot: Shot = { ...view, day, hour: hourOf(t) };
  const h = Math.round(zoom < 1 ? mix(PICTURE_H, full, zoom) : full);
  const paper = paperOf(spot, w, h);
  const camera = cameraAt(shot);
  const isStill = zoom >= ZOOM.day && Number.isInteger(zoom) && !pan;
  const parts = [
    weather(paper, camera, isStill),
    hill(paper, {
      geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
      down: h - PICTURE_H,
      share: 1 - (1 - clamp(zoom)) ** 1.6
    }),
    zoom > 0.35 ? marks(paper, camera, shot) : '',
    fading(paper, whole, zoom)
  ];
  const span = ['the hour', 'the day', 'three days'][Math.round(zoom)]!;
  const when = `${dayLabel(day).long}, ${format().clock(whole)}`;
  const label = `${spot.name}, ${span}. ${when}: ${callText(assess(spot, whole).call)}`;
  return {
    still: drawing('sky-art', { width: w, height: h, label }, parts.join('')),
    now: drawing('sky-now', { width: w, height: h }, zoom > 0.35 ? lineOfNow(paper, camera, shot, t) : '')
  };
}

/** An empty sky with the airspace, the hill and the scale of heights, for the sounding. `right` is where the winds begin. */
export function emptySky(paper: Paper, t: number, id: string, right: number) {
  return {
    behind: skySheet(`${id}b`, paper.w, paper.h),
    before:
      roofs(paper, right) +
      hill(paper) +
      axis(paper, GUTTER) +
      launchLine(paper, GUTTER + 2) +
      hillSigns(paper, momentOf(paper.spot, t).wind)
  };
}
