import type { Wing } from '@av/pilot';
import type { XcPolar } from './feed.ts';

/** Full speed-bar wing polars aligned with `packages/xc/src/polar.ts` (`47/53/60/82 km/h` at `2.05/2.10/2.20/2.85 m/s` sink). */
const barWing = (kmhSpeed: number, sinkMps: number): Wing => {
  const speed = kmhSpeed / 3.6;
  return { speed, ratio: speed / sinkMps, sink: 0 };
};
export const XC_POLAR_WINGS: Readonly<Record<XcPolar, Wing>> = {
  'pg-club': barWing(47, 2.05),
  'pg-sport': barWing(53, 2.1),
  'pg-comp': barWing(60, 2.2),
  'hang-glider': barWing(82, 2.85)
};
