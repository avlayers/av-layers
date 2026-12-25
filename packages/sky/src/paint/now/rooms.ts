/** The places of the wind on launch and of the wind over the ridge. The other numbers keep clear of them. */
import { clamp } from '../../math.ts';
import { isCalm } from '../../rules.ts';
import { plateWidth } from '../../shapes/index.ts';
import { isLee, type Scene } from './scene.ts';

interface WindPlace {
  /** 1 behind the launch, -1 in front of it. */
  readonly way: 1 | -1;
  /** The arrow, from its tail to its tip; null if there is none. */
  readonly arrow: { readonly tail: number; readonly tip: number } | null;
  /** Left edge of the numbers, and the height of both, px. */
  readonly left: number;
  readonly y: number;
}
/** Distance of the arrow from the windsock, and of the numbers from the arrow, px. */
const FROM_SOCK = 13;
const FROM_ARROW = 3;
/** Least length of an arrow, px. */
const SHORT = 13;
/** Right edge of the number of the climbs, px. */
function climbsEnd({ air: { lift }, storm, geo, frame }: Scene): number {
  if (!lift || storm || frame.marks.wind?.verdict === 'no') return 6;
  return geo.launchX - 122 + frame.height(lift.top).length * 4.3 + 7;
}
/** Beside the windsock, or above the ground behind it. Calm air and a wind across the picture have no arrow. */
export function windPlace(scene: Scene): WindPlace {
  const { wind, geo, launchY } = scene;
  const { launchX } = geo;
  const y = launchY - 17;
  if (isCalm(wind.speed) || wind.side === 'side')
    return { way: -1, arrow: null, left: launchX - FROM_SOCK + 2 - wind.width, y };
  if (wind.side === 'front') {
    const room = launchX - 20 - wind.width - climbsEnd(scene);
    const tip = launchX - FROM_SOCK;
    const tail = tip - Math.min(wind.arrowLength, Math.max(SHORT, room));
    return { way: -1, arrow: { tail, tip }, left: tail - FROM_ARROW - wind.width, y };
  }
  const tip = launchX + FROM_SOCK;
  const tail = tip + wind.arrowLength;
  const left = tail + FROM_ARROW;
  let high = y;
  for (let x = tip; x < left + wind.width + 10; x += 7) high = Math.min(high, geo.ground(x) - 15);
  return { way: 1, arrow: { tail, tip }, left, y: Math.max(15, high) };
}
/** The number of the wind over the ridge: its right edge and its baseline, px. */
export function leePlace({ place, geo, launchY, frame: { w } }: Scene): { readonly right: number; readonly y: number } {
  const crest = geo.y(Math.max(...place.back.map(([, z]) => z)));
  return { right: w - 14, y: Math.max(14, Math.min(crest, launchY) - 40) + 24 };
}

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
  if (frame.bare || inCloud) return [];
  if (isLee(scene)) {
    const { right, y } = leePlace(scene);
    const speed = frame.marks.lee?.value;
    if (speed === undefined) return [];
    const text = frame.speed(speed);
    return [roomOf(right - halfOf(text), y, text)];
  }
  if (!wind.own) return [];
  const { left, arrow, y } = windPlace(scene);
  const ends = [left, left + wind.width, ...(arrow ? [arrow.tail, arrow.tip] : [])];
  return [[Math.min(...ends), Math.max(...ends), y - ABOVE, y + ABOVE]];
}
/** The question mark for cloud without a known height, near the upper right corner: its middle and its baseline, px. */
export const UNKNOWN = '?';
export function unknownPlace(scene: Scene): { readonly x: number; readonly y: number } {
  const { w } = scene.frame;
  const y = 32;
  const places = [w - 20, w * 0.6, w * 0.45];
  const isFree = (x: number) => windRooms(scene).every(room => isApart(room, roomOf(x, y, UNKNOWN)));
  return { x: places.find(isFree) ?? places[0]!, y };
}
/** The first of several places for a number, as its middle, that is inside of the picture and clear of both winds and of the question mark. */
export function freePlace(scene: Scene, places: readonly number[], y: number, text: string): number | undefined {
  const { w } = scene.frame;
  const unknown = scene.air.unplaced.length ? [unknownPlace(scene)].map(at => roomOf(at.x, at.y, UNKNOWN)) : [];
  const taken = [...windRooms(scene), ...unknown];
  return places
    .map(x => clamp(x, halfOf(text), w - halfOf(text)))
    .find(x => taken.every(room => isApart(room, roomOf(x, y, text))));
}
