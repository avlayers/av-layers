/**
 * One hour at one place: a cut through the ground from the valley, over launch, to the ridge behind it, with the weather of the hour at its
 * real height.
 */
import type { Place } from '../../hour.ts';
import type { Air } from '../../read/index.ts';
import { airspace } from '../../shapes/index.ts';
import { group, words } from '../../svg.ts';
import {
  cloudNumber,
  clouds,
  falling,
  fogNumber,
  fogs,
  freezing,
  haze,
  hill,
  thunder,
  unknownCloud
} from './before.ts';
import {
  backdrop,
  climbNumber,
  climbs,
  cumulus,
  cumulusNumber,
  highCloud,
  inversions,
  ridges,
  wave
} from './behind.ts';
import { rose } from './dial.ts';
import { aloft, chimney, launch, lee } from './ground.ts';
import { COMPASS, zoneLabel } from './rooms.ts';
import { part, sceneOf, type NowFrame, type Scene } from './scene.ts';

export { rose } from './dial.ts';
export { nowGeo, type NowGeo } from './geo.ts';
export type { NowFrame, PartName } from './scene.ts';

const zones = ({ place, geo, frame }: Scene): string => airspace(place.airspace, geo.y, frame.w, geo.lo, geo.hi);
function zoneNumber(scene: Scene): string {
  const { zone, y } = zoneLabel(scene) ?? {};
  if (!zone || y === undefined) return '';
  const look = { size: 'xs', anchor: 'end', zone: zone.kind } as const;
  return words('airspace-name', scene.frame.w - 3, y, zone.label!, look);
}
const compass = ({ place: { sectors, guessed = false }, frame: { marks }, wind }: Scene): string =>
  sectors
    ? rose(COMPASS.at, COMPASS.at, COMPASS.r, { sectors, guessed, wind: wind.own, verdict: marks.from?.verdict })
    : '';

/** From the back to the front. Numbers are above lines and clouds. */
const LAYERS: readonly ((scene: Scene) => string)[] = [
  backdrop,
  ridges,
  highCloud,
  wave,
  inversions,
  cumulus,
  scene => part('lift', climbs(scene)),
  hill,
  clouds,
  unknownCloud,
  fogs,
  thunder,
  falling,
  freezing,
  zones,
  haze,
  zoneNumber,
  scene => part('cloud', cumulusNumber(scene)),
  scene => part('lift', climbNumber(scene)),
  cloudNumber,
  fogNumber,
  chimney,
  scene => part('wind', launch(scene)),
  scene => part('lee', lee(scene)),
  scene => part('aloft', aloft(scene)),
  scene => part('compass', compass(scene))
];
export function paintNow(air: Air, place: Place, frame: NowFrame): string {
  const scene = sceneOf(air, place, frame);
  const art = LAYERS.map(paint => paint(scene)).join('');
  return group('scene', art, { ...scene.look, grey: scene.grey && !scene.dark });
}
