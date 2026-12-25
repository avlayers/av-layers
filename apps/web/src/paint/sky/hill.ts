/** The hill of the launch. It is as wide as the picture of the hour, and shrinks into the gutter for the day. */
import type { Spot, Wind } from '@av/pilot';
import { shapes, type NowGeo } from '@av/sky';
import { angleBetween, mix, smoothstep } from '@av/sky/math';
import { placeOf } from '../place.ts';
import { GUTTER } from '../sheet.ts';
import type { Paper } from './paper.ts';

/** The transition from the picture into the gutter. */
interface Morph {
  /** Its place in the picture. */
  readonly geo: NowGeo;
  /** Distance of the picture from the upper edge, px. */
  readonly down: number;
  /** 0 in the picture, 1 in the gutter. */
  readonly share: number;
  /** Moved out to the left, px: the week has no gutter. */
  readonly out: number;
}
interface Ground {
  /** Metres from launch, and above the sea. */
  readonly metres: number;
  readonly z: number;
  readonly inGutter: shapes.Pt;
}
/** Width of the hill behind the launch, outside of the gutter, px. */
const BEHIND = 21;
function outline({ spot, scale: { lo, flat }, y }: Paper): readonly Ground[] {
  if (flat) return [];
  const { front, back } = placeOf(spot);
  const deep = -front[0]![0];
  return [
    ...front.map(([metres, z]) => ({ metres, z, inGutter: [GUTTER + (metres / deep) * GUTTER, y(z)] as const })),
    ...back.slice(1).map(([metres, z], i) => {
      /* behind the launch it always falls to the floor, whatever the real ground does */
      const share = (i + 1) / (back.length - 1);
      const height = mix(spot.alt + 30 * Math.sin(share * 9), lo, smoothstep(0.1, 1, share));
      return { metres, z, inGutter: [GUTTER + share * BEHIND, y(height)] as const };
    })
  ];
}
export function hill(paper: Paper, morph: Morph | null = null): string {
  const { scale, w, h, y } = paper;
  const floor = y(scale.lo);
  const moved = (inPicture: number, inGutter: number): number =>
    morph ? mix(inPicture + morph.down, inGutter, morph.share) : inGutter;
  const points = outline(paper).map(({ metres, z, inGutter: [x, at] }): shapes.Pt => {
    if (!morph) return [x, at];
    const { geo, share, out } = morph;
    return [mix(geo.x(metres), x, share) - out, moved(geo.y(z), at)];
  });
  const left = morph ? moved(morph.geo.y(scale.lo), floor) : floor;
  const last = points.at(-1);
  const right = morph && last ? mix(last[1], floor, morph.share) : floor;
  return shapes.ground([[-3, left], ...points, [w + 3, right]], w, h);
}

/** Wind that does not lift the sock, m/s. */
const HANGS = 1.1;
/** Wind onto the slope: the sock points to the hill. */
const isUphill = (spot: Spot, wind: Wind | null): boolean =>
  !wind || spot.faces === null || wind.speed < HANGS || angleBetween(wind.from, spot.faces) <= 90;
/** The launch with its windsock, and the flag of the landing. */
export function hillSigns({ spot, scale, y }: Paper, wind: Wind | null): string {
  if (scale.flat) return '';
  const at = y(spot.alt);
  const { landing } = placeOf(spot);
  const blowing = wind && { speed: wind.speed, side: isUphill(spot, wind) ? (1 as const) : (-1 as const) };
  return (
    shapes.windsock(GUTTER, at, blowing, { scale: 0.8 }) +
    shapes.launchDot(GUTTER, at, 4.5) +
    (landing === null ? '' : shapes.flag(9, y(landing) + 1))
  );
}
