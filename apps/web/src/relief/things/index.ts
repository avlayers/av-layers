/** What stands in the 3D view: the mast of wind over the open place, lift over the launches, airspace as rooms, the line you fly, wind as streaks. */
import type { Kit } from '@av/map/relief';
import { S } from '../../core/state.ts';
import type { Weather } from '../weather/index.ts';
import { flight, type FlightPoint } from './flight.ts';
import { gale, mast } from './mast.ts';
import { rain } from './rain.ts';
import { rooms } from './rooms.ts';
import type { Things } from './shared.ts';
import { stems } from './stems.ts';
import { streaks } from './streaks.ts';

export type { FlightPoint } from './flight.ts';
export { footOf } from './mast.ts';
export type { HeightMark } from './shared.ts';

interface Moment {
  readonly t: number;
  readonly weather: Weather;
  /** The line of an open glide or route. */
  readonly path: readonly FlightPoint[];
  /** Where the eye looks, radians. */
  readonly yaw: number;
}
export function standing(kit: Kit, { t, weather, path, yaw }: Moment): Things {
  const things: Things = { flat: [], free: [], marks: [], moves: false };
  const { pane, site, map } = S;
  rain(things, kit, weather);
  if (map.airspace) rooms(things, kit);
  streaks(things, kit);
  if (path.length > 1) flight(things, kit, path);
  if (pane === 'launch' && site) {
    if (kit.standing) gale(things, kit, site, t, yaw);
    else mast(things, kit, site, t, weather);
  }
  if (!pane || pane === 'layers' || pane === 'board') stems(things, kit);
  return things;
}
