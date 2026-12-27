/** The places of the wind on launch and of the wind over the ridge. The other numbers keep clear of them. */
import { UNKNOWN, type Zone } from '../../hour.ts';
import { clamp, minBy } from '../../math.ts';
import { isLight } from '../../rules.ts';
import { plateWidth, type Pt } from '../../shapes/index.ts';
import { widthOf } from '../../svg.ts';
import { hidesLift, isLee, liftWidth, type Climbs, type Mark, type Scene } from './scene.ts';

/** Left edge of the numbers of the wind on launch, and their middle, px. */
interface WindPlace {
  readonly left: number;
  readonly y: number;
}
/** Distance of the numbers from the windsock, and length of its cloth, px. */
const FROM_SOCK = 13;
const CLOTH = 20;
/** The compass in the upper left corner: its middle and its radius, px. */
export const COMPASS = { at: 27, r: 19 };
/** The climbs are this far in front of the launch, px. */
const climbsAt = ({ geo, tall }: Scene): number => geo.launchX - (tall ? 118 : 122);
/** The top of the lift in the picture, and the middle of its number, which is above the climbs or beside the compass, px. */
export const liftTop = ({ geo }: Scene, { top }: Climbs): number => Math.max(24, geo.y(top));
export function liftNumberAt(scene: Scene, lift: Climbs): number {
  const isBesideCompass = scene.place.sectors && liftTop(scene, lift) < 74;
  const least = isBesideCompass ? COMPASS.at + COMPASS.r + 3 + liftWidth(scene.frame, lift) / 2 : 30;
  return Math.max(least, climbsAt(scene));
}
/** The right edge of their number, px. */
function climbsEnd(scene: Scene): number {
  const { air, storm, frame } = scene;
  const { lift } = air;
  return !lift || storm || hidesLift(scene) ? 6 : liftNumberAt(scene, lift) + liftWidth(frame, lift) / 2;
}
/** The wind over the ridge that failed a check: one that falls onto launch, or a strong one above. */
const highMark = (scene: Scene): Mark | undefined => (isLee(scene) ? scene.frame.marks.lee : scene.frame.marks.aloft);
/** In front of the launch, on the side of the valley. A wind from behind blows the windsock there, so its numbers are behind the launch, if those of a wind over the ridge leave them the room. */
export function windPlace(scene: Scene): WindPlace {
  const { air, wind, geo, launchY } = scene;
  const { launchX } = geo;
  const y = launchY - 17;
  const inFront = launchX - FROM_SOCK + 2 - wind.width;
  if (isLight(wind.speed) || wind.side !== 'behind') return { left: inFront, y };
  const pastCloth = inFront - CLOTH;
  const hasRoom = pastCloth > climbsEnd(scene) + 4 && !air.unplaced.length;
  if (isLee(scene) || (highMark(scene) && hasRoom)) return { left: pastCloth, y };
  const left = launchX + FROM_SOCK;
  let high = y;
  for (let x = left; x < left + wind.width + 10; x += 7) high = Math.min(high, geo.ground(x) - 15);
  return { left, y: Math.max(15, high) };
}
/** The number of a wind over the ridge: its right edge and its baseline, px. */
export function highPlace({ place, geo, launchY, frame: { w } }: Scene): {
  readonly right: number;
  readonly y: number;
} {
  const crest = geo.y(Math.max(...place.back.map(([, z]) => z)));
  return { right: w - 14, y: Math.max(14, Math.min(crest, launchY) - 40) + 24 };
}

/** The arrow of a wind that falls from the ridge onto launch: its height at the right edge, its bend and its tip, px. */
export function leeLine(scene: Scene): { readonly top: number; readonly bend: Pt; readonly tip: Pt } {
  const { launchX } = scene.geo;
  const top = highPlace(scene).y - 24;
  const y = scene.launchY - 17;
  return { top, bend: [launchX + 78, (top + y) / 2 - 4], tip: [launchX + 24, y] };
}
/** Width of the sign beside the number of a strong wind above, px. */
export const SIGN = 30;

type Room = readonly [left: number, right: number, top: number, bottom: number];
/** Height of a number above and below its baseline, px. */
const ABOVE = 15;
const BELOW = 6;
const halfOf = (text: string): number => plateWidth(text, { size: 'lg' }) / 2;
/** The room of a number with its middle at `x` and its baseline at `y`. */
const roomOf = (x: number, y: number, text: string): Room => [x - halfOf(text), x + halfOf(text), y - ABOVE, y + BELOW];
const isApart = (a: Room, b: Room): boolean => a[1] < b[0] || a[0] > b[1] || a[3] < b[2] || a[2] > b[3];

function windRooms(scene: Scene): readonly Room[] {
  const { wind, frame, inCloud } = scene;
  if (inCloud) return [];
  const rooms: Room[] = [];
  if (isLee(scene)) {
    const { top, bend, tip } = leeLine(scene);
    rooms.push([bend[0], frame.w, top - 8, bend[1] + 4], [tip[0], bend[0], bend[1] - 6, tip[1] + 8]);
  }
  const high = highMark(scene);
  if (high) {
    const { right, y } = highPlace(scene);
    const wide = high.value === undefined ? 0 : 2 * halfOf(frame.speed(high.value));
    rooms.push([right - wide - (isLee(scene) ? 0 : SIGN), right, y - ABOVE, y + BELOW]);
  }
  if (wind.own) {
    const { left, y } = windPlace(scene);
    rooms.push([left, left + wind.width, y - ABOVE, y + ABOVE]);
  }
  return rooms;
}
/** The question mark for cloud without a known height, near the upper right corner: its middle and its baseline, px. */
export function unknownPlace(scene: Scene): { readonly x: number; readonly y: number } {
  const { w } = scene.frame;
  const y = 32;
  const places = [w - 20, w * 0.6, w * 0.45, w * 0.3];
  const isFree = (x: number) => windRooms(scene).every(room => isApart(room, roomOf(x, y, UNKNOWN)));
  return { x: places.find(isFree) ?? places[0]!, y };
}
/** The label of the lowest airspace over launch, at the right end of the line of its floor. Null without one in the picture. */
export function zoneLabel({
  place,
  geo,
  frame: { w }
}: Scene): { readonly zone: Zone; readonly y: number; readonly room: Room } | null {
  const over = (place.airspace ?? []).filter(({ from, label }) => label && from > place.launch && from < geo.hi);
  const zone = minBy(over, ({ from }) => from);
  if (!zone) return null;
  const line = geo.y(zone.from);
  const y = line < 18 ? line + 14 : line - 5;
  return { zone, y, room: [w - 6 - widthOf(zone.label!, 'xs'), w, y - 11, y + 4] };
}
/** The first of several places for a number, as its middle, that is inside of the picture and clear of both winds, of the question mark and of the airspace. */
export function freePlace(scene: Scene, places: readonly number[], y: number, text: string): number | undefined {
  const { w } = scene.frame;
  const unknown = scene.air.unplaced.length ? [unknownPlace(scene)].map(at => roomOf(at.x, at.y, UNKNOWN)) : [];
  const label = zoneLabel(scene);
  const taken = [...windRooms(scene), ...unknown, ...(label ? [label.room] : [])];
  return places
    .map(x => clamp(x, halfOf(text), w - halfOf(text)))
    .find(x => taken.every(room => isApart(room, roomOf(x, y, text))));
}
