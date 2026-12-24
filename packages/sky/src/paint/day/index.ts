/**
 * One day of sky: hours to the right, height up. The same code paints a full screen, a card, one of seven week columns and every
 * step of a zoom between them.
 */
import type { Day } from '../../day/index.ts';
import type { Place } from '../../hour.ts';
import { f } from '../../math.ts';
import { veil, sink, wave } from './aloft.ts';
import { arrivals } from './arrivals.ts';
import { cumulus, decks, storms, towers } from './clouds.ts';
import { gaps } from './gaps.ts';
import { climbs, lift } from './lift.ts';
import { haze, lids } from './lids.ts';
import { light } from './light.ts';
import { paperOf, type Frame, type Paper } from './paper.ts';
import { falling, fogs, freezing, icing } from './water.ts';
import { strong, valleyWind } from './wind.ts';

export type { Frame, Limits } from './paper.ts';
export { paintWind } from './wind.ts';

/** From the back to the front. */
const LAYERS: readonly ((paper: Paper) => string)[] = [
  light,
  veil,
  wave,
  sink,
  lift,
  strong,
  valleyWind,
  haze,
  lids,
  climbs,
  arrivals,
  decks,
  falling,
  cumulus,
  towers,
  storms,
  fogs,
  freezing,
  icing,
  gaps
];
export function paintDay(day: Day, place: Place, frame: Frame): string {
  if (!day.airs.length) return '';
  const paper = paperOf(day, place, frame);
  const { id, left, right, top, floor } = paper;
  const sheet = `<rect x="${f(left - 0.5)}" y="${top}" width="${f(right - left + 1)}" height="${f(floor + 12)}"/>`;
  return `<defs><clipPath id="${id}z">${sheet}</clipPath></defs><g clip-path="url(#${id}z)">${LAYERS.map(paint => paint(paper)).join('')}</g>`;
}
