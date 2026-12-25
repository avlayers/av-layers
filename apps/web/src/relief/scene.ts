/** The scene of the 3D view for the state the app is in: its air, its land, and everything that stands on it. */
import type { ReliefScene, World } from '@av/map/relief';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { drawnColours } from '../map/colours.ts';
import { hasPhoto, landUnder } from './land.ts';
import { flightLine, reachOver } from './plans.ts';
import { standing, type HeightMark } from './things/index.ts';
import { sourcesAt, weatherFrom, type Weather } from './weather/index.ts';

/** The air changes in steps of five minutes while time moves. */
const STEPS = 12;
let held: { readonly from: readonly unknown[]; readonly weather: Weather } | null = null;
/** The weather of a moment: worked out again when time goes on, or when the forecast it is made from is another one. */
function weatherNow(world: World, t: number): Weather {
  const { pane, site, map } = S;
  const sources = sourcesAt(world, t);
  /* the heights that matter are drawn on the slopes under a launch and under a route */
  const hasLines = pane === 'route' || (pane === 'launch' && site !== null);
  const isShown = map.cloud || map.rain || pane !== null;
  const from = [world, t, hasLines, isShown, S.theme, ...Object.values(sources)];
  if (!held || from.some((one, i) => one !== held!.from[i]))
    held = { from, weather: weatherFrom(world, t, sources, { hasLines, isShown }) };
  return held.weather;
}
interface View {
  /** Where the eye looks, radians. */
  readonly yaw: number;
  /** Nobody sees the picture: nothing has to move in it. */
  readonly isCovered: boolean;
  /** Draws signs and words over the picture. */
  words: (kit: Parameters<ReliefScene['words']>[0], marks: readonly HeightMark[], weather: Weather) => void;
}
export function sceneNow(world: World, { yaw, isCovered, words }: View): ReliefScene {
  const t = shownT();
  const { map, pane, theme, site } = S;
  const weather = weatherNow(world, Math.round(t * STEPS) / STEPS);
  const isStanding = S.stand && pane === 'launch' && site !== null;
  let marks: readonly HeightMark[] = [];
  return {
    t,
    photo: hasPhoto(),
    look: [theme, map.fade, drawnColours()?.key, reachOver()?.picture],
    light: [weather],
    puffs: weather.puffs,
    moment: weather.moment,
    stand: isStanding ? { at: site.at, z: Math.max(site.alt, world.land(...site.at)) } : null,
    paint: (box, size) => landUnder(world, box, size),
    build(kit) {
      const things = standing(kit, { t, weather, path: flightLine(), yaw });
      marks = things.marks;
      return { ...things, moves: things.moves && !isCovered };
    },
    words: kit => words(kit, marks, weather)
  };
}
