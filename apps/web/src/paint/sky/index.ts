/**
 * The sky over a launch at four zoom levels of one drawing: an hour, the day by height, three days, the week. @av/sky draws the weather. This
 * folder adds the hill, the scale of heights and everything along the time line.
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
import { cursor, dayMarks, daysMarks, lineAt, weekMarks, type Now } from './marks.ts';
import { paperOf, type Paper } from './paper.ts';
import { ZOOM } from './zoom.ts';

export { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
export { heightAt, paperOf, scaleOf, windHeights } from './paper.ts';
export { axisButton } from './axis.ts';
export { cameraAt } from './camera.ts';

interface SkyView extends Omit<Shot, 'day' | 'hour'> {
  readonly t: number;
  /** Height of the day and of the week. */
  readonly h: number;
}
/** Prefix of the ids of gradients and patterns. */
const ID = 'ky';
const fade = (shown: number, art: string): string => (shown > 0 ? group('shown', art, { shown }) : '');

/** The days appear while the picture opens. Up to three of them leave the gutter free, the week fills the sheet. */
function weather(paper: Paper, camera: Camera, isStill: boolean): string {
  const { w, h } = paper;
  const { zoom } = camera;
  const opened = smoothstep(0.4, 1, zoom);
  const gutter = (GUTTER - 1) * opened * (1 - clamp(zoom - ZOOM.days));
  const width = w - gutter - EDGE * opened * (1 - clamp(zoom - ZOOM.days));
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
/** Lines, numbers and marks on the weather. Those of the day, of the three days and of the week fade into each other. */
function marks(paper: Paper, camera: Camera, now: Now, pan: number): string {
  const { zoom, xOf, wide, night } = camera;
  const { spot } = paper;
  const { day, hour, moment } = now;
  const opened = smoothstep(0.4, 0.85, zoom);
  const isWeek = zoom > ZOOM.days;
  const from = isWeek ? 0 : GUTTER;
  /* while a day slides in, the time line is at its final position */
  const isSliding = pan !== 0 && zoom <= ZOOM.day;
  const x = xOf(day)(hour) + (isSliding ? pan * (wide + night) : 0);
  const lines = axis(paper, from, 1 - smoothstep(ZOOM.days, 2.4, zoom)) + launchLine(paper, from && from + 2, !isWeek);
  const ofDay = isSliding ? '' : dayMarks(paper, camera, ID, now);
  const layers = [
    [smoothstep(0.35, 0.95, zoom), lines],
    [opened, lineAt(paper, x)],
    [opened * (1 - smoothstep(1.1, 1.6, zoom)), zoom < 1.6 ? ofDay : ''],
    [
      smoothstep(1.4, ZOOM.days, zoom) * (1 - clamp(2 * (zoom - ZOOM.days))),
      zoom > 1.4 ? daysMarks(paper, camera, ID) : ''
    ],
    [smoothstep(2.4, ZOOM.week, zoom), isWeek ? weekMarks(paper, camera, day) : ''],
    [opened * (1 - clamp(zoom - ZOOM.days)), hillSigns(paper, moment.wind)],
    [opened, cursor(paper, x)]
  ] as const;
  const art = layers.map(([shown, layer]) => fade(shown, layer)).join('');
  return art + (!isWeek && zoom > 0.98 && !spot.flat ? axisButton(paper, GUTTER - 3) : '');
}

export function sky(spot: Spot, { t, h: full, ...shot }: SkyView): string {
  const { zoom, w, pan } = shot;
  const [day, hour, whole] = [dayOf(t), hourOf(t), wholeHour(t)];
  const h = Math.round(zoom < 1 ? mix(PICTURE_H, full, zoom) : full);
  const paper = paperOf(spot, w, h);
  const camera = cameraAt({ ...shot, day, hour });
  const isStill = zoom >= ZOOM.day && Number.isInteger(zoom) && !pan;
  const parts = [
    weather(paper, camera, isStill),
    hill(paper, {
      geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
      down: h - PICTURE_H,
      share: 1 - (1 - clamp(zoom)) ** 1.6,
      out: clamp(zoom - ZOOM.days) * 60
    }),
    zoom > 0.35 ? marks(paper, camera, { t, day, hour, moment: momentOf(spot, t) }, pan) : '',
    fading(paper, whole, zoom)
  ];
  const span = ['the hour', 'the day', 'three days', 'the week'][Math.round(zoom)]!;
  const when = `${dayLabel(day).long}, ${format().clock(whole)}`;
  const label = `${spot.name}, ${span}. ${when}: ${callText(assess(spot, whole).call)}`;
  return drawing('sky-art', { width: w, height: h, label }, parts.join(''));
}

/** An empty sky with the hill and the scale of heights, for the sounding. */
export function emptySky(paper: Paper, t: number, id: string): { readonly behind: string; readonly before: string } {
  return {
    behind: skySheet(`${id}b`, paper.w, paper.h),
    before:
      hill(paper) +
      axis(paper, GUTTER, 1) +
      launchLine(paper, GUTTER + 2, true) +
      hillSigns(paper, momentOf(paper.spot, t).wind)
  };
}
