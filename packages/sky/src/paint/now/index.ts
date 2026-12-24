/**
 * One hour at one place: a true cut through the ground from the landing, over launch, to the ridge behind,
 * with that hour's weather at its real height. The picture people see first, so it carries the fewest words.
 */
import type { Place } from '../../hour.ts';
import type { Air } from '../../read/index.ts';
import { rooms } from '../../shapes/index.ts';
import { deckNumber, decks, falling, fogNumber, fogs, freezing, haze, hill, thunder } from './before.ts';
import { backdrop, climbNumber, climbs, cumulus, cumulusNumber, lids, ridges, veil, wave } from './behind.ts';
import { rose } from './dial.ts';
import { chimney, landing, launch, lee } from './ground.ts';
import { sceneOf, type NowFrame, type Scene } from './scene.ts';

export { rose, sock } from './dial.ts';
export { nowGeo, type NowGeo } from './geo.ts';
export type { Mark, NowFrame } from './scene.ts';

const airspace = ({ place, geo, frame }: Scene): string => rooms(place.airspace, geo.y, frame.w, geo.lo, geo.hi);
const compass = ({ frame, wind, dark }: Scene): string =>
  frame.sectors && !frame.bare ? rose(frame.sectors, wind.own, 27, 27, 19, dark, frame.guessed) : '';

/** From the back to the front. Heights are written over every line and cloud. */
const LAYERS: readonly ((scene: Scene) => string)[] = [
  backdrop,
  ridges,
  veil,
  wave,
  lids,
  cumulus,
  climbs,
  hill,
  decks,
  fogs,
  thunder,
  falling,
  freezing,
  airspace,
  cumulusNumber,
  climbNumber,
  deckNumber,
  fogNumber,
  chimney,
  landing,
  launch,
  lee,
  haze,
  compass
];
export function paintNow(air: Air, place: Place, frame: NowFrame): string {
  const scene = sceneOf(air, place, frame);
  return LAYERS.map(paint => paint(scene)).join('') + (frame.live ?? '');
}
