/** The objects in the 3D view: wind and lift over a launch, airspace and its side view, the flight path, rain and wind streaks. */
import type { FrameContext } from '@av/map/relief';
import { S, usedPane } from '../../core/state.ts';
import { showsLaunches, type OpenView } from '../open.ts';
import type { Weather } from '../weather/index.ts';
import { airspace } from './airspace.ts';
import { cutLine } from './cut.ts';
import { flight } from './flight.ts';
import { launchWind, mast } from './mast.ts';
import { rain } from './rain.ts';
import type { SceneObjects } from './shared.ts';
import { stems } from './stems.ts';
import { streaks } from './streaks.ts';

export { footOf } from './mast.ts';
export type { HeightMark } from './shared.ts';

interface Shown {
  readonly t: number;
  readonly weather: Weather;
  readonly open: OpenView;
}
export function objects(context: FrameContext, { t, weather, open }: Shown): SceneObjects {
  const out: SceneObjects = { flat: [], free: [], marks: [], moves: false };
  const { kind, spot, path } = open;
  if (S.map.rain || kind !== 'map') rain(out, context, weather);
  const isCut = usedPane(S) === 'zone';
  if (S.map.airspace || isCut) airspace(out, context);
  streaks(out, context);
  if (isCut) cutLine(out, context);
  if (path.length > 1) flight(out, context, path);
  if (kind === 'launch' && spot) {
    if (context.isFromLaunch) launchWind(out, context, spot, t);
    else mast(out, context, spot, t, weather);
  }
  if (showsLaunches(open)) stems(out, context, spot);
  return out;
}
