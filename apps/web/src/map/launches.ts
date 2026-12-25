/** Launches in view with their calls for the hour, most important first. */
import { valueOf } from '@av/feed';
import { edges, type Stage } from '@av/map';
import { RANK, type Box, type Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { heightOf } from '../core/bar.ts';
import { S } from '../core/state.ts';
import { feed, judge, launchHour, lookNow, type Look } from '../core/world.ts';

/** The map shows launches from this scale on, px per unit. */
const LAUNCHES_FROM = 0.16;
export const launchesIn = (box: Box): readonly Spot[] =>
  S.map.k < LAUNCHES_FROM ? [] : (valueOf(feed().launches(box)) ?? []);
const MOST = 260;
/** Also launches this far outside the screen, so marks slide in at the edge, px. */
const RIM = 10;

export interface Shown {
  readonly spot: Spot;
  readonly look: Look;
  readonly x: number;
  readonly y: number;
}
let inView: readonly Shown[] = [];
export const launchesInView = (): readonly { readonly spot: Spot; readonly look: Look }[] => inView;
/** Order of the last complete hour. Marks keep it while the next hour loads. */
let places: ReadonlyMap<string, number> = new Map();

const first = (is: boolean): number => (is ? 0 : 1);
/** From the hour of the map, or from the full forecast if the launch is open. */
const lookAt = (spot: Spot): Look => (S.site?.id === spot.id ? lookNow(spot) : judge(spot, launchHour(spot, S.t)));

/** The open launch first, then saved ones, then by the call. */
export function updateLaunches(stage: Stage): readonly Shown[] {
  const [right, floor] = edges(stage.size);
  const open = S.site;
  const all = launchesIn(stage.bounds(20));
  const isMissing = open?.kind === 'launch' && !all.some(({ id }) => id === open.id);
  const shown = (isMissing ? [...all, open] : all).flatMap(spot => {
    const [x, y] = stage.at(...spot.at);
    const isIn = x > -RIM && y > 4 && x < right + RIM && y < floor + RIM;
    return isIn ? [{ spot, x, y, look: lookAt(spot) }] : [];
  });
  const saved = new Set(S.saved.map(({ id }) => id));
  const isWaiting = shown.some(({ look }) => look.call.waiting);
  const mine = [({ spot }: Shown) => first(spot.id === open?.id), ({ spot }: Shown) => first(saved.has(spot.id))];
  const order = isWaiting
    ? by(...mine, ({ spot }) => places.get(spot.id) ?? MOST)
    : by<Shown>(
        ...mine,
        ({ look }) => RANK[look.call.verdict],
        ({ look }) => Number(look.call.soft),
        ({ spot, look }) => -heightOf(look.call.verdict, look.facts, spot.alt)
      );
  inView = shown.sort(order).slice(0, MOST);
  if (!isWaiting) places = new Map(inView.map(({ spot }, i) => [spot.id, i]));
  return inView;
}
