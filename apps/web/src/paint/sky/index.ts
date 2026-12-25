/**
 * The sky over a launch at three zooms of one drawing: this hour (0), the day by height (1), the whole week (2).
 * @av/sky draws the weather. This folder owns the camera, the hill that doubles as the scale of heights, and what stands along the line of time.
 */
import { REASONS, VERDICTS, type Spot } from '@av/pilot';
import { nowGeo } from '@av/sky';
import { f, mix, soft } from '@av/sky/math';
import { escapeText } from '@av/ui';
import { dayOf, hourOf, wholeHour } from '../../core/time.ts';
import { dayLabel, look } from '../../core/world.ts';
import { momentOf } from '../moment.ts';
import { picture } from '../picture.ts';
import { airOf, placeOf } from '../place.ts';
import { EDGE, GUTTER, PICTURE_H, skyGradient } from '../text.ts';
import { axis, axisButton, launchLine } from './axis.ts';
import { cameraAt, type Camera } from './camera.ts';
import { days } from './days.ts';
import { hill, hillSigns } from './hill.ts';
import { dayMarks, slidingMarks, weekLine, weekMarks } from './marks.ts';
import { paperOf, type Paper } from './paper.ts';

export { heightAt, paperOf, scaleOf, windHeights } from './paper.ts';
export { axisButton } from './axis.ts';

interface SkyView {
  /** 0 this hour, 1 the day, 2 the week, and everything between. */
  readonly zoom: number;
  readonly t: number;
  readonly w: number;
  /** Height of the day and of the week. */
  readonly h: number;
  /** Days the paper is pushed sideways while one slides in. */
  readonly pan: number;
}
/** Names of gradients and patterns begin with it. */
const ID = 'ky';
const group = (opacity: number, art: string): string => `<g opacity="${opacity.toFixed(2)}">${art}</g>`;
const paperArt = ({ w, h }: Paper, id: string): string => `<rect width="${w}" height="${h}" fill="url(#${id}b)"/>`;

/** The days show up while the picture opens; over the day they leave the gutter free, over the week they fill the paper. */
function weather(paper: Paper, camera: Camera, zoom: number, isStill: boolean): string {
  const { w, h } = paper;
  const { isWeek, way } = camera;
  const opened = soft(0.4, 1, zoom);
  const left = isWeek ? mix(GUTTER, 0, way) : mix(0, GUTTER - 1, opened);
  const wide = isWeek ? w : w - mix(0, GUTTER - 1 + EDGE, opened);
  return (
    `<defs>${skyGradient(`${ID}b`)}<clipPath id="${ID}c"><rect x="${f(left)}" width="${f(wide)}" height="${h}"/></clipPath></defs>` +
    paperArt(paper, ID) +
    `<g clip-path="url(#${ID}c)" opacity="${(isWeek ? 1 : soft(0.04, 0.42, zoom)).toFixed(2)}">${days(paper, camera, ID, isStill)}</g>`
  );
}
/** While it unrolls, the picture it came from fades away in its place. */
function fading({ spot, w, h }: Paper, t: number, zoom: number): string {
  if (zoom >= 0.5) return '';
  const art = picture(spot, t, look(spot, t), { w, h: PICTURE_H, id: `o${spot.id}` });
  const inside = art.replace(/^<svg[^>]*>|<\/svg>$/g, '');
  return `<svg x="0" y="${h - PICTURE_H}" width="${w}" height="${PICTURE_H}" opacity="${(1 - soft(0, 0.3, zoom)).toFixed(2)}">${inside}</svg>`;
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
    const fade = isWeek ? 1 - soft(1, 1.4, zoom) : 1;
    const lines = axis(paper, from, fade) + launchLine(paper, isWeek ? 0 : GUTTER + 2, !isWeek);
    parts.push(group(soft(0.35, 0.95, zoom), lines));
  }
  if (!isWeek && zoom > 0.35) {
    const marks = pan ? slidingMarks(paper, hour) : dayMarks(paper, camera, ID, { t, day, hour, moment });
    parts.push(group(soft(0.4, 0.85, zoom), marks + hillSigns(paper, moment.wind)));
  }
  if (isWeek) {
    parts.push(group(soft(1.4, 2, zoom), weekMarks(paper, camera, day)));
    parts.push(weekLine(paper, camera.xOf(day)(hour)));
  }
  parts.push(fading(paper, whole, zoom));
  if (zoom > 0.98 && !isWeek && !spot.flat) parts.push(axisButton(paper, GUTTER - 3));
  const { verdict, reason } = look(spot, whole).call;
  const span = isWeek ? 'the week' : dayLabel(day).long;
  const words = VERDICTS[verdict] + (reason ? `, ${REASONS[reason].name}` : '');
  return `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${escapeText(spot.name)}, ${span}: ${words}">${parts.join('')}</svg>`;
}

/** An empty sky with the hill and the scale of heights in front of it, for the sounding. */
export function emptySky(paper: Paper, t: number, id: string): { readonly behind: string; readonly before: string } {
  return {
    behind: `<defs>${skyGradient(`${id}b`)}</defs>${paperArt(paper, id)}`,
    before:
      hill(paper) +
      axis(paper, GUTTER, 1) +
      launchLine(paper, GUTTER + 2, true) +
      hillSigns(paper, momentOf(paper.spot, t).wind)
  };
}
