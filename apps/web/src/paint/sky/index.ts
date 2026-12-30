/**
 * The sky over a launch: an hour, which opens into the day by height or into three days. @av/sky draws the weather. This folder
 * adds the hill, the scale of heights and everything along the time line. What moves with the time is a small drawing of its own over the
 * large one, which changes only where the time line needs room.
 */
import { callText, type Spot } from '@av/pilot';
import { nowGeo } from '@av/sky';
import { mix, smoothstep } from '@av/air/math';
import { clipShape, drawing, group, placed, rect } from '@av/sky/svg';
import { assess } from '../../core/assessment.ts';
import { dayLabel } from '../../core/clock.ts';
import { format } from '../../core/format.ts';
import type { Span } from '../../core/state.ts';
import { dayOf, hourOf, wholeHour } from '../../core/time.ts';
import { momentOf } from '../moment.ts';
import { pictureArt } from '../picture.ts';
import { airOf, placeOf } from '../place.ts';
import { EDGE, GUTTER, PICTURE_H, skySheet } from '../sheet.ts';
import { axis, axisButton, launchLine } from './axis.ts';
import { cameraAt, stripAt, type Camera, type Change, type Shot, type Strip } from './camera.ts';
import { daysIn, weatherOn, type Field } from './days.ts';
import { hill, hillSigns } from './hill.ts';
import { ladder } from './ladder.ts';
import { cursor, dayRows, dayWinds, lineAt, marksOn, sideAt, textsOn } from './marks.ts';
import { paperOf, type Paper } from './paper.ts';
import { roofAreas, roofChips, roofsArt, roofsOver, type Area } from './roofs.ts';

export { climbChip, climbRow, coverRow, warmthRow } from './edges.ts';
export { winds } from './ladder.ts';
export { heightAt, paperOf, peakOf, scaleOf, touchedAt } from './paper.ts';
export { axisButton } from './axis.ts';
export { cameraAt, type Change, type Shown, type Strip } from './camera.ts';

interface SkyView extends Omit<Shot, 'day' | 'hour'> {
  readonly t: number;
  /** Height of the days. */
  readonly h: number;
  readonly change: Change | null;
}
/** Prefix of the ids of gradients and patterns. */
const ID = 'ky';
const fade = (shown: number, art: string): string => (shown > 0 ? group('shown', art, { shown }) : '');
type Layer = readonly [shown: number, art: string];
const faded = (layers: readonly Layer[]): string => layers.map(([shown, art]) => fade(shown, art)).join('');

/** What a drawing of the sky is made of. */
interface Scene {
  readonly paper: Paper;
  readonly shot: Shot;
  readonly camera: Camera;
  /** The camera of the days before, while they move. */
  readonly before: Camera | null;
  /** The part with the days, beside the gutter, and the days in it. */
  readonly field: Field;
  readonly days: readonly number[];
}
function sceneOf(spot: Spot, shot: Shot, height: number, change: Change | null): Scene {
  const { open, w } = shot;
  const paper = paperOf(spot, w, Math.round(mix(PICTURE_H, height, open)));
  const camera = cameraAt(shot);
  const before = change && cameraAt({ ...shot, shown: change.before });
  const edge = smoothstep(0.4, 1, open);
  const field = { left: (GUTTER - 1) * edge, right: w - EDGE * edge };
  return { paper, shot, camera, before, field, days: daysIn(field, before ? [camera, before] : [camera]) };
}
/** What moves with the days. Outside of the field it is cut off. */
const inField = (name: string, art: string): string => group('', group(name, art), { clip: `${ID}c` });

/** The days appear while the picture opens. */
function weather({ paper, shot, camera, field: { left, right }, days }: Scene): string {
  const { w, h } = paper;
  const { open, shown } = shot;
  const art = weatherOn(paper, camera, days, { id: ID, span: shown.span, isStill: open === 1 });
  return (
    skySheet(`${ID}b`, w, h) +
    clipShape(`${ID}c`, rect('', { x: left, width: right - left, height: h })) +
    fade(smoothstep(0.04, 0.42, open), inField('sky-days', art))
  );
}
/** The picture of the hour fades while it opens into the days. */
function fading({ spot, w, h }: Paper, t: number, open: number): string {
  if (open >= 0.5) return '';
  const art = pictureArt(spot, t, assess(spot, t), { w, h: PICTURE_H, id: `o${spot.id}` });
  return fade(1 - smoothstep(0, 0.3, open), placed({ y: h - PICTURE_H }, art));
}
/** The names and numbers of three days, and the airspace, whose chips are beside them. */
function textsIn({ paper, shot, camera, days }: Scene): {
  readonly texts: readonly Area[];
  readonly roofs: ReturnType<typeof roofsOver>;
} {
  const { w } = paper;
  if (shot.shown.span === 1) return { texts: [], roofs: roofsOver(paper, [w]) };
  const texts = textsOn(paper, camera, days);
  const ends = days.map(day => camera.leftOf(day) + camera.wide).filter(end => end > w / 3 && end < w - EDGE - 1);
  return { texts, roofs: roofsOver(paper, [w, ...ends.toReversed()], texts) };
}
type Texts = ReturnType<typeof textsIn>;
/** The lines and numbers show when the picture is nearly open. */
const openedAt = (open: number): number => smoothstep(0.4, 0.85, open);
/** Lines, numbers and marks on the weather. A day that comes in has no marks yet. */
function marks({ paper, shot, camera, days }: Scene, { roofs }: Texts): string {
  const { open, shown } = shot;
  const onDays =
    shown.span === 1
      ? roofAreas(paper, roofs)
      : roofsArt(paper, roofs, inField('sky-names', marksOn(paper, camera, days)));
  return (
    faded([
      [smoothstep(0.35, 0.95, open), axis(paper, GUTTER) + launchLine(paper, GUTTER + 2)],
      [openedAt(open), onDays]
    ]) + (open > 0.98 && !paper.spot.flat ? axisButton(paper, GUTTER - 3) : '')
  );
}
/** The time line, and what is above it: the rows of the day, and the values of the hour. From day to day the line keeps its place. */
function lineOfNow(scene: Scene, { texts, roofs }: Texts, t: number, change: Change | null): string {
  const { paper, shot, camera, before } = scene;
  const { open, shown, day, hour } = shot;
  const moment = momentOf(paper.spot, t);
  const goal = camera.xOf(day)(hour);
  const isSame = change?.before.span === 1 && shown.span === 1;
  const x = before && change && !isSame ? mix(before.xOf(day)(hour), goal, change.share) : goal;
  const ofDay = (): string => (before ? '' : dayWinds(paper, camera, shot));
  const values = (): string => dayRows(paper, camera, day) + ladder(paper, { x, side: sideAt(hour), t, now: moment });
  return fade(
    openedAt(open),
    (shown.span === 1 ? ofDay() + roofChips(roofs) : '') +
      lineAt(paper, x, [...texts, ...roofs.map(({ chip }) => chip)]) +
      (shown.span === 1 && !before ? values() : '') +
      hillSigns(paper, moment.wind) +
      cursor(paper, x)
  );
}

const NAMES: Readonly<Record<Span, string>> = { 1: 'the day', 3: 'three days' };
/** The drawing, and what moves with the time over it. */
interface SkyArt {
  readonly still: string;
  readonly now: string;
  /** Full accessible name including the current hour, set on `.sky-art` without reparsing `still`. */
  readonly label: string;
  /** Where the days are while others come in. */
  readonly strip: Strip | null;
}
export function sky(spot: Spot, { t, h: height, change, ...view }: SkyView): SkyArt {
  const { open, w, shown } = view;
  const [day, whole] = [dayOf(t), wholeHour(t)];
  const scene = sceneOf(spot, { ...view, day, hour: hourOf(t) }, height, change);
  const { paper, camera, before } = scene;
  const { h } = paper;
  const texts = open > 0.35 ? textsIn(scene) : null;
  const morph =
    open < 1
      ? {
          geo: nowGeo(placeOf(spot), airOf(spot, whole), w, PICTURE_H),
          down: h - PICTURE_H,
          share: 1 - (1 - open) ** 1.6
        }
      : null;
  const parts = [weather(scene), hill(paper, morph), texts ? marks(scene, texts) : '', fading(paper, whole, open)];
  const when = `${dayLabel(day).long}, ${format().clock(whole)}`;
  const what = open < 0.5 ? 'the hour' : NAMES[shown.span];
  const staticLabel = `${spot.name}, ${what}.`;
  const label = `${staticLabel} ${when}: ${callText(assess(spot, whole).call)}`;
  return {
    still: drawing('sky-art', { width: w, height: h, label: staticLabel }, parts.join('')),
    now: texts ? drawing('sky-now', { width: w, height: h }, lineOfNow(scene, texts, t, change)) : '',
    label,
    strip: before && change && stripAt(before, camera, day, change.share)
  };
}

/** An empty sky with the airspace, the hill and the scale of heights, for the sounding. `right` is where the winds begin. */
export function emptySky(paper: Paper, t: number, id: string, right: number) {
  return {
    behind: skySheet(`${id}b`, paper.w, paper.h),
    before:
      roofsArt(paper, roofsOver(paper, [right])) +
      hill(paper) +
      axis(paper, GUTTER) +
      launchLine(paper, GUTTER + 2) +
      hillSigns(paper, momentOf(paper.spot, t).wind)
  };
}
