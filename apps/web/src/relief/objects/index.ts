/** The objects in the 3D view: wind and lift over a launch, airspace, the flight path, rain and wind streaks. */
import type { FrameContext } from '@av/map/relief';
import { S } from '../../core/state.ts';
import type { OpenView } from '../open.ts';
import type { Weather } from '../weather/index.ts';
import { airspace } from './airspace.ts';
import { flight } from './flight.ts';
import { launchWind, mast } from './mast.ts';
import { rain } from './rain.ts';
import type { SceneObjects } from './shared.ts';
import { stems } from './stems.ts';
import { streaks } from './streaks.ts';

export { footOf } from './mast.ts';
export type { HeightMark } from './shared.ts';

interface Moment {
  readonly t: number;
  readonly weather: Weather;
  readonly open: OpenView;
  /** Direction of the camera, radians. */
  readonly yaw: number;
}
export function objects(context: FrameContext, { t, weather, open, yaw }: Moment): SceneObjects {
  const out: SceneObjects = { flat: [], free: [], marks: [], moves: false };
  const { kind, spot, path } = open;
  rain(out, context, weather);
  if (S.map.airspace) airspace(out, context);
  streaks(out, context);
  if (path.length > 1) flight(out, context, path);
  if (kind === 'launch' && spot) {
    if (context.isFromLaunch) launchWind(out, context, spot, t, yaw);
    else mast(out, context, spot, t, weather);
  }
  if (kind === 'map') stems(out, context);
  return out;
}
