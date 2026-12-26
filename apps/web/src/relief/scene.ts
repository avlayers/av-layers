/** The scene of the 3D view for the current state: weather, land and objects. */
import type { FrameContext, ReliefScene, World } from '@av/map/relief';
import { Cache } from '@av/sky/cache';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { hasPhoto, landUnder } from './land.ts';
import { footOf, objects, type HeightMark } from './objects/index.ts';
import { openView, type OpenView } from './open.ts';
import { tintOver } from './tint.ts';
import { sourcesAt, weatherFrom, type Weather } from './weather/index.ts';

/** The weather changes in steps of 5 minutes while the time moves. */
const STEPS_PER_HOUR = 12;
const weathers = new Cache<string, Weather>(1);
/** The weather of a moment. A launch, a glide and a route always have it, the map as far as it is on. */
function weatherNow(world: World, t: number, { kind }: OpenView): Weather {
  const { map } = S;
  const sources = sourcesAt(world, t);
  const shows = {
    /* lines on the slopes for the top of the lift, cloud base and freezing level */
    hasLines: kind === 'route' || kind === 'launch',
    hasClouds: map.cloud || kind !== 'map',
    hasStorms: map.rain || kind !== 'map'
  };
  const inputs = [world, t, S.theme, ...Object.values(shows), ...Object.values(sources)];
  return weathers.of('now', () => weatherFrom(world, t, sources, shows), inputs);
}
/** What the labels refer to. */
interface LabelledScene {
  readonly marks: readonly HeightMark[];
  readonly weather: Weather;
  readonly open: OpenView;
}
interface View {
  /** Something covers the picture, so nothing moves in it. */
  readonly isCovered: boolean;
  redraw(): void;
  drawLabels(context: FrameContext, scene: LabelledScene): void;
}
export function sceneNow(world: World, { isCovered, redraw, drawLabels }: View): ReliefScene {
  const t = shownT();
  const open = openView();
  const weather = weatherNow(world, Math.round(t * STEPS_PER_HOUR) / STEPS_PER_HOUR, open);
  const launch = S.fromLaunch && open.kind === 'launch' ? open.spot : null;
  let marks: readonly HeightMark[] = [];
  return {
    t,
    photo: hasPhoto(),
    look: [S.theme],
    tint: tintOver(world, redraw),
    light: [weather],
    puffs: weather.puffs,
    conditions: weather.conditions,
    launchView: launch && { at: launch.at, z: footOf({ world }, launch) },
    paint: (box, size) => landUnder(world, box, size),
    build(context) {
      const built = objects(context, { t, weather, open });
      marks = built.marks;
      return { ...built, moves: built.moves && !isCovered };
    },
    drawLabels: context => drawLabels(context, { marks, weather, open })
  };
}
