/** The scene of the 3D view for the state the app is in: its air, its land, and everything that stands on it. */
import type { ReliefScene, World } from '@av/map/relief';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { feedVersion } from '../core/world.ts';
import { drawnColours } from '../map/colours.ts';
import { heightKey } from '../map/fields.ts';
import { aimNow, subjectNow } from './aim.ts';
import { landUnder } from './land.ts';
import { flightLine } from './plans.ts';
import { standing, type HeightMark } from './things/index.ts';
import { NO_MOMENT, weatherAt, type Weather } from './weather/index.ts';

/** The air changes in steps of five minutes while time moves. */
const STEPS = 12;
let held: { readonly key: string; readonly weather: Weather } | null = null;
/** null until the ground is known. */
function weatherNow(world: World | null, key: string, t: number): Weather | null {
  if (world && held?.key !== key)
    held = { key, weather: weatherAt(world, t, S.pane === 'route' || (S.pane === 'launch' && S.site !== null)) };
  return held && held.weather;
}
/** Changes when the picture of the land does. */
function lookNow(middle: string): string {
  const { map, theme, pane, glide, wing } = S;
  const isGlide = pane === 'glide';
  const hour = map.layer !== 'call' || isGlide ? Math.floor(S.t) : '';
  const reach = isGlide ? JSON.stringify([glide, wing]) : '';
  const layer = [map.layer, map.bare, map.fade, heightKey(), drawnColours()?.key ?? ''];
  return [theme, ...layer, hour, reach, feedVersion(), middle].join('|');
}
interface View {
  /** Where the eye looks, radians. */
  readonly yaw: number;
  /** Draws signs and words over the picture. */
  words: (kit: Parameters<ReliefScene['words']>[0], marks: readonly HeightMark[], weather: Weather) => void;
}
export function sceneNow(world: World | null, view: View): ReliefScene {
  const t = shownT();
  const { map, pane, model, theme, site } = S;
  const middle = world?.middle.map(Math.round).join() ?? '';
  const step = Math.round(t * STEPS) / STEPS;
  const subject = subjectNow();
  const hour = [subject, step, feedVersion(), map.cloud, map.rain, pane, model, theme, middle].join('|');
  const weather = weatherNow(world, hour, step);
  const isStanding = S.stand && pane === 'launch' && site !== null;
  let marks: readonly HeightMark[] = [];
  return {
    subject,
    aim: aimNow(),
    t,
    photo: theme === 'sat',
    hour,
    look: lookNow(middle),
    puffs: weather?.puffs ?? [],
    moment: weather?.moment ?? NO_MOMENT,
    stand: isStanding ? { at: site.at, z: Math.max(site.alt, world?.land(...site.at) ?? 0) } : null,
    paint: landUnder,
    build(kit) {
      if (!weather) return { flat: [], free: [], moves: false };
      const things = standing(kit, { t, weather, path: flightLine(), yaw: view.yaw });
      marks = things.marks;
      return things;
    },
    words(kit) {
      if (weather) view.words(kit, marks, weather);
    }
  };
}
