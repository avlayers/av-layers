/** The air of one day: hours to the right, height up. The same code draws the full screen, a card and one of several days. */
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { clipShape, group, rect } from '../../svg.ts';
import { highCloud, sink, wave } from './aloft.ts';
import { arrivals } from './arrivals.ts';
import { cumulus, decks, storms, towers } from './clouds.ts';
import { gaps } from './gaps.ts';
import { modelGround } from './ground.ts';
import { haze, inversions } from './inversions.ts';
import { guides, lift, tops, torn } from './lift.ts';
import { light } from './light.ts';
import { paperOf, type Frame, type Paper } from './paper.ts';
import { humid, isotherms } from './temperature.ts';
import { falling, fogs, freezing, icing } from './water.ts';
import { strong } from './wind.ts';

export type { Frame } from './paper.ts';
export { paintWind } from './wind.ts';

/** From the back to the front. */
const LAYERS: readonly ((paper: Paper) => string)[] = [
  light,
  highCloud,
  wave,
  sink,
  humid,
  modelGround,
  lift,
  isotherms,
  strong,
  haze,
  inversions,
  torn,
  guides,
  decks,
  falling,
  cumulus,
  towers,
  storms,
  arrivals,
  fogs,
  freezing,
  icing,
  tops,
  gaps
];
/** What tells days apart that are side by side: the lift, the clouds and what falls from them. */
const FEW: readonly ((paper: Paper) => string)[] = [lift, decks, falling, cumulus, towers, storms, gaps];
export function paintDay(day: Day, place: Place, frame: Frame): string {
  if (!day.airs.length) return '';
  const paper = paperOf(day, place, frame);
  const { id, left, right, top, floor, detail } = paper;
  const sheet = rect('', { x: left - 0.5, y: top, width: right - left + 1, height: floor + 12 });
  const art = (paper.small ? FEW : LAYERS).map(paint => paint(paper)).join('');
  return clipShape(`${id}z`, sheet) + group('day-art', art, { clip: `${id}z`, detail });
}
