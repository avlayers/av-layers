/** Where things are on the paper of one hour. Shared with the day view that unrolls out of it, so the hill can shrink into its height scale. */
import type { Place } from '../../hour.ts';
import { f } from '../../math.ts';
import type { Air } from '../../read/index.ts';
import { heightOn, type Pt } from '../../shapes/index.ts';

export interface NowGeo {
  /** Metres from launch, and metres above the sea, on paper. */
  readonly x: (metres: number) => number;
  readonly y: (z: number) => number;
  /** Paper height of the ground. */
  readonly ground: (x: number) => number;
  /** The ground as a path. */
  readonly line: string;
  readonly launchX: number;
  readonly lo: number;
  readonly hi: number;
}

/** The height the picture has to reach: over the ridge, and up to the clouds and climbs a tall one has room for. */
function ceiling(place: Place, air: Air, tall: boolean): number {
  const crest = Math.max(...place.back.map(([, z]) => z));
  const deck = air.decks.find(({ cover, level }) => cover > 0.35 && level !== 'high');
  const base = deck ? deck.lo : (air.heap?.lo ?? null);
  let hi = Math.max(crest + 90, place.launch + 380);
  if (base !== null && base < hi + (tall ? 2500 : 900)) hi = Math.max(hi, base + (tall ? 420 : 130));
  if (tall && air.lift) hi = Math.max(hi, air.lift.top + 260);
  return hi;
}
export const isTall = (height: number): boolean => height > 200;

export function nowGeo(place: Place, air: Air, w: number, h: number): NowGeo {
  const tall = isTall(h);
  const deep = -place.front[0][0];
  const back = place.back.at(-1)![0];
  const launchX = w * 0.56;
  const low = Math.min(...place.front.map(([, z]) => z));
  const need = ceiling(place, air, tall);
  /* launch never sits lower than a share of the picture: there must be sky to look at and ground to stand on */
  const share = tall ? 0.3 : 0.4;
  const hi = Math.max(need, (place.launch - share * (low - (need - low) * 0.09)) / (1 - share));
  const lo = low - (hi - low) * 0.09;
  const x = (metres: number) =>
    metres <= 0 ? launchX + (metres / deep) * launchX : launchX + (metres / back) * (w - launchX);
  const y = (z: number) => h - 8 - ((z - lo) / (hi - lo)) * (h - 20);
  const points = [...place.front, ...place.back].map(([metres, z]): Pt => [x(metres), y(z)]);
  return {
    x,
    y,
    ground: at => heightOn(points, at),
    line: points.map(([px, py], i) => `${i ? 'L' : 'M'}${f(px)} ${f(py)}`).join(''),
    launchX,
    lo,
    hi
  };
}
