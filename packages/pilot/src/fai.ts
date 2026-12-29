/** FAI triangle scoring, 28% sector polygons, and 20%/5% closing rings in world `Pos` units. */
import { closingCircleRing, faiSectorRing, scoreCore, signedTurnRad } from '@av/contracts/fai';
import { distanceM, lonNear } from '@av/contracts/geometry';
import { latLon, xy, type Pos } from './geo.ts';

type FaiTuple = readonly [
  points: number,
  badge: string | null,
  scoredM: number,
  rings: readonly (readonly Pos[] | null)[]
];

const BADGES = { fai: 'FAI', flat: 'Flat', open: null } as const;
let lastPts: readonly Pos[] | null = null;
let lastOut: FaiTuple | null = null;

export function faiOverlay(pts: readonly Pos[]): FaiTuple {
  if (pts === lastPts && lastOut) return lastOut;
  const geo = pts.map(p => latLon(p));
  const near = geo[0]?.lon ?? 0;
  const toPos = (ring: readonly [number, number][] | null): Pos[] | null =>
    ring ? ring.map(([lon, lat]) => xy(lat, lonNear(lon, near))) : null;
  const [kind, , , scoredM, , sc, , tri, , c, r20, r5] = scoreCore(geo, distanceM);
  const side: 1 | -1 = tri && signedTurnRad(tri[0], tri[1], tri[2]) < 0 ? -1 : 1;
  lastPts = pts;
  lastOut = [
    sc,
    BADGES[kind],
    scoredM,
    tri
      ? [
          ...[2, 0, 1].map(i => toPos(faiSectorRing(tri[i]!, tri[(i + 1) % 3]!, tri[(i + 2) % 3]!, 24, near, side))),
          c ? toPos(closingCircleRing(c, r20, 64, near)) : null,
          c ? toPos(closingCircleRing(c, r5, 64, near)) : null
        ]
      : []
  ];
  return lastOut;
}
