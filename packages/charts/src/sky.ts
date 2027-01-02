/**
 * The Windgram: the picture of an hour, which opens into the day by height or into three days. @av/sky draws the weather. This package
 * adds the hill, the scale of heights and everything along the time line. What moves with the time is a small drawing of its own over the
 * large one, which changes only where the time line needs room.
 */
import type { NowGeo } from '@av/sky';
import { mix, smoothstep } from '@av/air/math';
import { clipShape, drawingParts, group, placed, rect, type DrawingParts, type Hits } from '@av/sky/svg';
import { axis, axisButton, launchLine } from './axis.ts';
import { cameraAt, stripAt, type Camera, type Change, type Shot, type Span, type Strip } from './camera.ts';
import { daysIn, weatherOn, type Field } from './days.ts';
import { hill, hillSigns } from './hill.ts';
import { ladder } from './ladder.ts';
import { cursor, dayRows, dayWinds, lineAt, marksOn, sideAt, textsOn } from './marks.ts';
import { momentOf } from './moment.ts';
import { paperOf, type Paper } from './paper.ts';
import { roofAreas, roofChips, roofsArt, roofsOver, type Area } from './roofs.ts';
import { skySheet } from './parts.ts';
import { EDGE, GUTTER, PICTURE_H } from './sheet.ts';
import { dayOf, hourOf, isInDay } from '@av/feed';
import type { View } from './view.ts';

/** The picture of the hour that opens into the days, `PICTURE_H` px high. */
interface Picture {
  readonly geo: NowGeo;
  art(down: number): string;
}
interface SkyStyle extends Omit<Shot, 'day' | 'hour'> {
  readonly hits?: Hits;
  readonly t: number;
  /** Height of the values, m above the sea. */
  readonly z: number;
  /** Height of the days. */
  readonly h: number;
  readonly change: Change | null;
  /** Needed until it is open. */
  picture?(): Picture;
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
function sceneOf(view: View, shot: Shot, height: number, change: Change | null, hits?: Hits): Scene {
  const { open, w } = shot;
  const paper = paperOf(view, w, Math.round(mix(PICTURE_H, height, open)), openedAt(open) ? hits : undefined);
  const camera = cameraAt(view, shot);
  const before = change && cameraAt(view, { ...shot, shown: change.before });
  const edge = smoothstep(0.4, 1, open);
  const field = { left: (GUTTER - 1) * edge, right: w - EDGE * edge };
  return { paper, shot, camera, before, field, days: daysIn(view, field, before ? [camera, before] : [camera]) };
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
function fading({ h }: Paper, picture: Picture | undefined, open: number): string {
  const down = h - PICTURE_H;
  return picture && open < 0.3 ? fade(1 - smoothstep(0, 0.3, open), placed({ y: down }, picture.art(down))) : '';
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
    ]) + (open > 0.98 && !paper.spot.flat ? axisButton(paper) : '')
  );
}
/**
 * The time line, and what is above it: the rows of the day, and the values of the hour. From day to day the line keeps its place. An hour
 * that is not in the drawing has only the rows.
 */
function lineOfNow(
  scene: Scene,
  { texts, roofs }: Texts,
  { t, z, change }: Pick<SkyStyle, 't' | 'z' | 'change'>
): string {
  const { paper, shot, camera, before } = scene;
  const { open, shown, day, hour } = shot;
  const moment = momentOf(paper.view, t);
  const goal = camera.xOf(day)(hour);
  const isSame = change?.before.span === 1 && shown.span === 1;
  const x = before && change && !isSame ? mix(before.xOf(day)(hour), goal, change.share) : goal;
  const ofDay = (): string => (before ? '' : dayWinds(paper, camera, shot));
  const values = (): string => ladder(paper, { x, side: sideAt(hour), t, now: moment });
  const isIn = isInDay(paper.view.hours, hour);
  return fade(
    openedAt(open),
    (shown.span === 1 ? ofDay() + roofChips(paper, roofs) : '') +
      (isIn ? lineAt(paper, x, [...texts, ...roofs.map(({ chip }) => chip)]) : '') +
      (shown.span === 1 && !before ? dayRows(paper, camera, { day, hour }) + (isIn ? values() : '') : '') +
      hillSigns(paper, moment.wind) +
      (isIn ? cursor(paper, x, z) : '')
  );
}

const NAMES: Readonly<Record<Span, string>> = { 1: 'the day', 2: 'two days', 3: 'three days' };
/** The drawing, and what moves with the time over it. */
interface SkyArt {
  readonly still: DrawingParts;
  readonly now: DrawingParts | null;
  /** What the drawing shows: `Elfer, the day.` */
  readonly label: string;
  /** Where the days are while others come in. */
  readonly strip: Strip | null;
}
export function sky(view: View, { t, z, h: height, change, picture, hits, ...style }: SkyStyle): SkyArt {
  const { open, w, shown } = style;
  const day = dayOf(t);
  const scene = sceneOf(view, { ...style, day, hour: hourOf(t) }, height, change, hits);
  const { paper, camera, before } = scene;
  const { h } = paper;
  const texts = open > 0.35 ? textsIn(scene) : null;
  const hour = open < 1 ? picture?.() : undefined;
  const morph = hour ? { geo: hour.geo, down: h - PICTURE_H, share: 1 - (1 - open) ** 1.6 } : null;
  const parts = [weather(scene), hill(paper, morph), texts ? marks(scene, texts) : '', fading(paper, hour, open)];
  const what = open < 0.5 ? 'the hour' : NAMES[shown.span];
  const label = `${view.spot.name}, ${what}.`;
  return {
    still: drawingParts('sky-art', { width: w, height: h, label }, parts.join('')),
    now: texts && drawingParts('sky-now', { width: w, height: h }, lineOfNow(scene, texts, { t, z, change })),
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
      hillSigns(paper, momentOf(paper.view, t).wind)
  };
}
