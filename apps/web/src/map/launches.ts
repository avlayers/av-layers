/** Launches in view with their calls for the hour, most important first. */
import { valueOf } from '@av/feed';
import { edges, type Stage } from '@av/map';
import { RANK, type Box, type Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { assessHour, assessNow, type Assessment } from '../core/assessment.ts';
import { heightOf } from '../core/bar.ts';
import { feed } from '../core/feed.ts';
import { S } from '../core/state.ts';
import { launchHour } from '../core/view.ts';

/** The map shows launches from this scale on, px per unit. */
const LAUNCHES_FROM = 0.16;
export const launchesIn = (box: Box): readonly Spot[] =>
  S.map.k < LAUNCHES_FROM ? [] : (valueOf(feed().launches(box)) ?? []);
const MOST = 260;
/** Also launches this far outside the screen, so marks slide in at the edge, px. */
const RIM = 10;

export interface Shown {
  readonly spot: Spot;
  readonly assessment: Assessment;
  readonly x: number;
  readonly y: number;
}
let inView: readonly Shown[] = [];
export const launchesInView = (): readonly { readonly spot: Spot; readonly assessment: Assessment }[] => inView;
/** Order of the last complete hour. Marks keep it while the next hour loads. */
let places: ReadonlyMap<string, number> = new Map();

const first = (is: boolean): number => (is ? 0 : 1);
/** From the hour of the map, or from the full forecast if the launch is open. */
const lookAt = (spot: Spot): Assessment =>
  S.site?.id === spot.id ? assessNow(spot) : assessHour(spot, launchHour(spot, S.t));

/** The open launch first, then saved ones, then by the call. */
export function updateLaunches(stage: Stage): readonly Shown[] {
  const [right, floor] = edges(stage.size);
  const open = S.site;
  const all = launchesIn(stage.bounds(20));
  const isMissing = open?.kind === 'launch' && !all.some(({ id }) => id === open.id);
  const shown = (isMissing ? [...all, open] : all).flatMap(spot => {
    const [x, y] = stage.at(...spot.at);
    const isIn = x > -RIM && y > 4 && x < right + RIM && y < floor + RIM;
    return isIn ? [{ spot, x, y, assessment: lookAt(spot) }] : [];
  });
  const saved = new Set(S.saved.map(({ id }) => id));
  const isWaiting = shown.some(({ assessment }) => assessment.call.waiting);
  const mine = [({ spot }: Shown) => first(spot.id === open?.id), ({ spot }: Shown) => first(saved.has(spot.id))];
  const order = isWaiting
    ? by(...mine, ({ spot }) => places.get(spot.id) ?? MOST)
    : by<Shown>(
        ...mine,
        ({ assessment }) => RANK[assessment.call.verdict],
        ({ assessment }) => Number(assessment.call.soft),
        ({ spot, assessment }) => -heightOf(assessment.call.verdict, assessment.facts, spot.alt)
      );
  inView = shown.sort(order).slice(0, MOST);
  if (!isWaiting) places = new Map(inView.map(({ spot }, i) => [spot.id, i]));
  return inView;
}
