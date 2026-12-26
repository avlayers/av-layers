/** Places in the Stubai valley, and airspace around them. */
import type { AirZone } from '../src/airspace.ts';
import { xy, type Pos } from '../src/geo.ts';

export const KREUZJOCH = xy(47.1451, 11.3078);
export const NEDER = xy(47.0608, 11.247);
export const TELFES = xy(47.1546, 11.355);

/** A square with sides of twice `half`, in world units. */
export const square = ([x, y]: Pos, half: number): readonly (readonly Pos[])[] => [
  [
    [x - half, y - half],
    [x + half, y - half],
    [x + half, y + half],
    [x - half, y + half]
  ]
];
export const sea = (metres: number) => ({ metres, overGround: false });
export const ground = (metres: number) => ({ metres, overGround: true });
/** Controlled airspace from the ground to 3,000 m, with the changes of a test. */
export const zoneOn = (rings: AirZone['rings'], change: Partial<AirZone> = {}): AirZone => ({
  name: 'CTR',
  kind: 'ctl',
  floor: sea(0),
  ceiling: sea(3000),
  rings,
  ...change
});
