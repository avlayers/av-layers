/** The scene of the 3D view for the current state: weather, land and objects. */
import type { ReliefScene, World } from '@av/map/relief';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { drawnColours } from '../map/colours.ts';
import { hasPhoto, landUnder } from './land.ts';
import { objects, type HeightMark } from './objects/index.ts';
import { flightLine, reachOver } from './plans.ts';
import { sourcesAt, weatherFrom, type Weather } from './weather/index.ts';

/** The weather changes in steps of 5 minutes while the time moves. */
const STEPS_PER_HOUR = 12;
let held: { readonly from: readonly unknown[]; readonly weather: Weather } | null = null;
/** The weather of a moment, cached until the time or the forecast changes. */
function weatherNow(world: World, t: number): Weather {
  const { pane, site, map } = S;
  const sources = sourcesAt(world, t);
  /* a launch and a route have lines on the slopes for the top of the lift, cloud base and freezing level */
  const hasLines = pane === 'route' || (pane === 'launch' && site !== null);
  const isShown = map.cloud || map.rain || pane !== null;
  const from = [world, t, hasLines, isShown, S.theme, ...Object.values(sources)];
  if (!held || from.some((one, i) => one !== held!.from[i]))
    held = { from, weather: weatherFrom(world, t, sources, { hasLines, isShown }) };
  return held.weather;
}
interface View {
  /** Direction of the camera, radians. */
  readonly yaw: number;
  /** Something covers the picture, so nothing moves in it. */
  readonly isCovered: boolean;
  /** Draws the labels. */
  drawLabels: (
    context: Parameters<ReliefScene['drawLabels']>[0],
    marks: readonly HeightMark[],
    weather: Weather
  ) => void;
}
export function sceneNow(world: World, { yaw, isCovered, drawLabels }: View): ReliefScene {
  const t = shownT();
  const { map, pane, theme, site } = S;
  const weather = weatherNow(world, Math.round(t * STEPS_PER_HOUR) / STEPS_PER_HOUR);
  const isFromLaunch = S.fromLaunch && pane === 'launch' && site !== null;
  let marks: readonly HeightMark[] = [];
  return {
    t,
    photo: hasPhoto(),
    look: [theme, map.opacity, drawnColours()?.key, reachOver()?.picture],
    light: [weather],
    puffs: weather.puffs,
    moment: weather.moment,
    launchView: isFromLaunch ? { at: site.at, z: Math.max(site.alt, world.land(...site.at)) } : null,
    paint: (box, size) => landUnder(world, box, size),
    build(context) {
      const built = objects(context, { t, weather, path: flightLine(), yaw });
      marks = built.marks;
      return { ...built, moves: built.moves && !isCovered };
    },
    drawLabels: context => drawLabels(context, marks, weather)
  };
}
