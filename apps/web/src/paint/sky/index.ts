/**
 * The sky over a launch at three zoom levels of one drawing: an hour (0), the day by height (1), the week (2). @av/sky draws the weather. This
 * folder adds the hill, the scale of heights and everything along the time line.
 */
import { callText, type Spot } from '@av/pilot';
import { nowGeo } from '@av/sky';
import { mix, smoothstep } from '@av/sky/math';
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
import { cameraAt, type Camera } from './camera.ts';
import { days } from './days.ts';
import { hill, hillSigns } from './hill.ts';
import { dayMarks, slidingMarks, weekLine, weekMarks } from './marks.ts';
import { paperOf, type Paper } from './paper.ts';

export { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
export { heightAt, paperOf, scaleOf, windHeights } from './paper.ts';
export { axisButton } from './axis.ts';

interface SkyView {
  /** 0 an hour, 1 the day, 2 the week. */
  readonly zoom: number;
  readonly t: number;
  readonly w: number;
  /** Height of the day and of the week. */
  readonly h: number;
  /** Offset in days while another day slides in. */
  readonly pan: number;
}
/** Prefix of the ids of gradients and patterns. */
const ID = 'ky';
const fade = (shown: number, art: string): string => group('shown', art, { shown });

/** The days appear while the picture opens. A day leaves the gutter free, the week fills the sheet. */
function weather(paper: Paper, camera: Camera, zoom: number, isStill: boolean): string {
  const { w, h } = paper;
  const { isWeek, way } = camera;
  const opened = smoothstep(0.4, 1, zoom);
  const x = isWeek ? mix(GUTTER, 0, way) : mix(0, GUTTER - 1, opened);
  const width = isWeek ? w : w - mix(0, GUTTER - 1 + EDGE, opened);
  const clipped = group('', days(paper, camera, ID, isStill), { clip: `${ID}c` });
  return (
    skySheet(`${ID}b`, w, h) +
    clipShape(`${ID}c`, rect('', { x, width, height: h })) +
    fade(isWeek ? 1 : smoothstep(0.04, 0.42, zoom), clipped)
  );
}
/** The picture of the hour fades while it opens into the day. */
function fading({ spot, w, h }: Paper, t: number, zoom: number): string {
  if (zoom >= 0.5) return '';
  const art = pictureArt(spot, t, assess(spot, t), { w, h: PICTURE_H, id: `o${spot.id}` });
  return fade(1 - smoothstep(0, 0.3, zoom), placed({ y: h - PICTURE_H }, art));
}

export function sky(spot: Spot, { zoom, t, w, h: full, pan }: SkyView): string {
  const day = dayOf(t);
  const hour = hourOf(t);
  const whole = wholeHour(t);
  const h = Math.round(zoom < 1 ? mix(PICTURE_H, full, zoom) : full);
  const paper = paperOf(spot, w, h);
  const camera = cameraAt({ zoom, w, day, hour, pan });
  const { isWeek, way } = camera;
  const moment = momentOf(spot, t);
  const parts = [
    weather(paper, camera, zoom, (zoom === 1 || zoom === 2) && !pan),
    hill(paper, {
      geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
      down: h - PICTURE_H,
      share: isWeek ? 1 : 1 - (1 - zoom) ** 1.6,
      out: isWeek ? way * 60 : 0
    })
  ];
  if (zoom > 0.3) {
    const from = isWeek ? 0 : GUTTER;
    const seen = isWeek ? 1 - smoothstep(1, 1.4, zoom) : 1;
    const lines = axis(paper, from, seen) + launchLine(paper, isWeek ? 0 : GUTTER + 2, !isWeek);
    parts.push(fade(smoothstep(0.35, 0.95, zoom), lines));
  }
  if (!isWeek && zoom > 0.35) {
    const marks = pan ? slidingMarks(paper, hour) : dayMarks(paper, camera, ID, { t, day, hour, moment });
    parts.push(fade(smoothstep(0.4, 0.85, zoom), marks + hillSigns(paper, moment.wind)));
  }
  if (isWeek) {
    parts.push(fade(smoothstep(1.4, 2, zoom), weekMarks(paper, camera, day)));
    parts.push(weekLine(paper, camera.xOf(day)(hour)));
  }
  parts.push(fading(paper, whole, zoom));
  if (zoom > 0.98 && !isWeek && !spot.flat) parts.push(axisButton(paper, GUTTER - 3));
  const span = isWeek ? 'the week' : 'the day';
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
