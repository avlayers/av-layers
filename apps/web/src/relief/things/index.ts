/** The objects in the 3D view: wind and lift over a launch, airspace, the flight path, rain and wind streaks. */
import type { FrameContext } from '@av/map/relief';
import { S } from '../../core/state.ts';
import type { Weather } from '../weather/index.ts';
import { airspace } from './airspace.ts';
import { flight, type FlightPoint } from './flight.ts';
import { launchWind, mast } from './mast.ts';
import { rain } from './rain.ts';
import type { Things } from './shared.ts';
import { stems } from './stems.ts';
import { streaks } from './streaks.ts';

export type { FlightPoint } from './flight.ts';
export { footOf } from './mast.ts';
export type { HeightMark } from './shared.ts';

interface Moment {
  readonly t: number;
  readonly weather: Weather;
  /** The path of the open glide or route. */
  readonly path: readonly FlightPoint[];
  /** Direction of the camera, radians. */
  readonly yaw: number;
}
export function objects(kit: FrameContext, { t, weather, path, yaw }: Moment): Things {
  const things: Things = { flat: [], free: [], marks: [], moves: false };
  const { pane, site, map } = S;
  rain(things, kit, weather);
  if (map.airspace) airspace(things, kit);
  streaks(things, kit);
  if (path.length > 1) flight(things, kit, path);
  if (pane === 'launch' && site) {
    if (kit.isFromLaunch) launchWind(things, kit, site, t, yaw);
    else mast(things, kit, site, t, weather);
  }
  if (!pane || pane === 'layers' || pane === 'board') stems(things, kit);
  return things;
}
