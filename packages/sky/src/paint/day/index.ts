/** The air of one day: hours to the right, height up. The same code draws the full screen, a card and one of several days. */
import { cloudsOf, type Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { between } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { clipShape, group, rect } from '../../svg.ts';
import { highCloud, sink, wave } from './aloft.ts';
import { arrivals } from './arrivals.ts';
import { clouds, pulls } from './clouds.ts';
import { gaps } from './gaps.ts';
import { modelGround } from './ground.ts';
import { haze, inversions } from './inversions.ts';
import { guides, lift, tops, torn } from './lift.ts';
import { light } from './light.ts';
import { paperOf, sheetOf, type Frame, type Paper } from './paper.ts';
import { storms, towers } from './storms.ts';
import { degrees, humid, isotherms } from './temperature.ts';
import { falling, fogs, freezing, icing } from './water.ts';

export type { Frame } from './paper.ts';
export { paintWind } from './wind.ts';

/** From the back to the front. */
const LAYERS: readonly ((paper: Paper) => string)[] = [
  light,
  highCloud,
  wave,
  sink,
  modelGround,
  lift,
  humid,
  isotherms,
  haze,
  inversions,
  torn,
  guides,
  falling,
  clouds,
  pulls,
  towers,
  storms,
  arrivals,
  fogs,
  freezing,
  icing,
  tops,
  gaps,
  degrees
];
/** What tells days apart that are side by side: the lift, the clouds and what falls from them, and the freezing level. */
const FEW: readonly ((paper: Paper) => string)[] = [lift, falling, clouds, towers, storms, freezing, gaps];
export function paintDay(day: Day, place: Place, frame: Frame): string {
  if (!day.airs.length) return '';
  const paper = paperOf(day, place, frame);
  const { id, left, right, top, floor } = paper;
  const sheet = rect('', { x: left - 0.5, y: top, width: right - left + 1, height: floor + 12 });
  const art = (paper.small ? FEW : LAYERS).map(paint => paint(paper)).join('');
  return clipShape(`${id}z`, sheet) + group('day-art', art, { clip: `${id}z` });
}

/** The air over a place in a row of places, and its position, px. Null without a forecast. */
interface Column {
  readonly x: number;
  readonly air: Air | null;
}
interface Row extends Pick<Frame, 'id' | 'y' | 'lo' | 'hi' | 'floor' | 'detail'> {
  readonly left: number;
  readonly right: number;
}
/** The clouds along a line, joined from place to place like those of a day from hour to hour. */
export function paintClouds(columns: readonly Column[], { left, right, ...frame }: Row): string {
  const known = columns.find(({ air }) => air)?.air;
  if (!known) return '';
  const clear: Air = { ...known, decks: [], thermalCloud: null };
  const airs = columns.map(({ air }, i): Air => ({ ...(air ?? clear), hour: { ...known.hour, hour: i } }));
  const [from, to] = [-0.5, columns.length - 0.5];
  const places = [from, ...columns.keys(), to];
  const xs = [left, ...columns.map(({ x }) => x), right];
  return clouds(
    sheetOf({ airs, features: cloudsOf(airs) }, { ...frame, from, to, x: place => between(places, xs, place) })
  );
}
