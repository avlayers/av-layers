/** The hill a launch stands on. In the picture of the hour it fills the width; over the day it has shrunk into the gutter beside the scale. */
import type { Blow, Spot } from '@av/pilot';
import { sock, type NowGeo } from '@av/sky';
import { f, mix, soft, turn } from '@av/sky/math';
import { light } from '@av/tokens';
import { placeOf } from '../place.ts';
import { GUTTER, INK } from '../text.ts';
import type { Paper } from './paper.ts';

/** The hill on its way from the picture into the gutter. */
interface Morph {
  /** Where it stands in the picture. */
  readonly geo: NowGeo;
  /** How far the picture lies under the top of the paper, px. */
  readonly down: number;
  /** 0 as in the picture, 1 in the gutter. */
  readonly share: number;
  /** Pushed out of the paper on the left, px: the week has no gutter. */
  readonly out: number;
}
type Point = readonly [x: number, y: number];
interface Ground {
  /** Metres from launch and above the sea: where the point is in the picture. */
  readonly metres: number;
  readonly z: number;
  readonly inGutter: Point;
}
/** Behind the launch the hill reaches this far out of the gutter, px. */
const BEHIND = 21;
function outline({ spot, scale: { lo, flat }, y }: Paper): readonly Ground[] {
  if (flat) return [];
  const { front, back } = placeOf(spot);
  const deep = -front[0]![0];
  return [
    ...front.map(([metres, z]) => ({ metres, z, inGutter: [GUTTER + (metres / deep) * GUTTER, y(z)] as const })),
    ...back.slice(1).map(([metres, z], i) => {
      /* there it falls down to the floor, a little rough, whatever the real ground does */
      const share = (i + 1) / (back.length - 1);
      const height = mix(spot.alt + 30 * Math.sin(share * 9), lo, soft(0.1, 1, share));
      return { metres, z, inGutter: [GUTTER + share * BEHIND, y(height)] as const };
    })
  ];
}
export function hill(paper: Paper, morph: Morph | null = null): string {
  const { scale, w, h, y } = paper;
  const floor = y(scale.lo);
  const moved = (inPicture: number, inGutter: number): number =>
    morph ? mix(inPicture + morph.down, inGutter, morph.share) : inGutter;
  const points = outline(paper).map(({ metres, z, inGutter: [x, at] }): Point => {
    if (!morph) return [x, at];
    const { geo, share, out } = morph;
    return [mix(geo.x(metres), x, share) - out, moved(geo.y(z), at)];
  });
  const left = morph ? moved(morph.geo.y(scale.lo), floor) : floor;
  const last = points.at(-1);
  const right = morph && last ? mix(last[1], floor, morph.share) : floor;
  const line = points.map(([x, at]) => `L${f(x)} ${f(at)}`).join('');
  return `<path d="M-2 ${h + 2}L-2 ${f(left)}${line}L${w + 2} ${f(right)}V${h + 2}Z" fill="var(--wm-ground)" stroke="#2f4a40" stroke-width="1.300" stroke-opacity=".55" stroke-linejoin="round"/>`;
}

/** Below this the sock hangs, m/s. */
const HANGS = 1.1;
/** Whether the wind blows up the slope, so the sock streams into the hill. */
const isUphill = (spot: Spot, wind: Blow | null): boolean =>
  !wind || spot.faces === null || wind.speed < HANGS || turn(wind.from, spot.faces) <= 90;
/** The dot of the launch with its sock, and the flag of the landing. */
export function hillSigns({ spot, scale, y }: Paper, wind: Blow | null): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const { landing } = placeOf(spot);
  const pole = `<path d="M${GUTTER} ${f(at)}v-25" stroke="${INK}" stroke-width="2.400" stroke-linecap="round"/>`;
  const streaming = wind ? sock(GUTTER, at - 23.5, wind.speed, isUphill(spot, wind) ? 1 : -1, 0.86) : '';
  const dot = `<circle cx="${GUTTER}" cy="${f(at)}" r="4.500" fill="#fff" stroke="${light.ink}" stroke-width="2.200"/>`;
  const flag =
    landing === null
      ? ''
      : `<path d="M9 ${f(y(landing) + 1)}v-15l9.500 3-9.500 3.800" stroke="${INK}" stroke-width="1.800" fill="#fff" stroke-linejoin="round"/>`;
  return pole + streaming + dot + flag;
}
