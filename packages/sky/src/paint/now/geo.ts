/** Positions in the picture of one hour. The day view starts from it when it opens. */
import { valleyOf, type Place } from '../../hour.ts';
import type { Air } from '../../read/index.ts';
import { RULES } from '../../rules.ts';
import { heightOn, type Pt } from '../../shapes/index.ts';

export interface NowGeo {
  /** Metres from launch and metres above the sea to px. */
  readonly x: (metres: number) => number;
  readonly y: (z: number) => number;
  /** The ground, px. */
  readonly line: readonly Pt[];
  readonly ground: (x: number) => number;
  readonly launchX: number;
  readonly lo: number;
  readonly hi: number;
}

/** The picture shows at least the ridge, and in a tall one also the clouds and the top of the climbs. */
function ceiling(place: Place, air: Air, tall: boolean): number {
  const crest = Math.max(...place.back.map(([, z]) => z));
  const deck = air.decks.find(({ cover, level }) => cover > RULES.coverSeen && level !== 'high');
  const base = deck ? deck.lo : (air.thermalCloud?.lo ?? null);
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
  const low = valleyOf(place);
  const need = ceiling(place, air, tall);
  /* launch is never lower than this share of the picture */
  const share = tall ? 0.3 : 0.4;
  const hi = Math.max(need, (place.launch - share * (low - (need - low) * 0.09)) / (1 - share));
  const lo = low - (hi - low) * 0.09;
  const x = (metres: number) =>
    metres <= 0 ? launchX + (metres / deep) * launchX : launchX + (metres / back) * (w - launchX);
  const y = (z: number) => h - 8 - ((z - lo) / (hi - lo)) * (h - 20);
  const line = [...place.front, ...place.back].map(([metres, z]): Pt => [x(metres), y(z)]);
  return {
    x,
    y,
    line,
    ground: at => heightOn(line, at),
    launchX,
    lo,
    hi
  };
}
