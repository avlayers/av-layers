/** Launches in view with their calls for the hour, most important first. */
import { ready, valueOf, type Reading } from '@av/feed';
import type { Box, Pos, Spot } from '@av/pilot';
import { by } from '@av/sky/math';
import { assessOne, bestFirst, type Assessment } from '../core/assessment.ts';
import { viewFeed } from '../core/feed.ts';
import { hasWeek } from '../core/forecast.ts';
import { launchHour, launchHoursReading } from '../core/launchhours.ts';
import { isSavingData } from '../core/net.ts';
import { isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { isMapMoving, viewBox, viewScale } from '../core/view.ts';
import { mapHour } from './tools.ts';

/** Launches are shown from this scale on, px per unit. */
const LAUNCHES_FROM = 0.16;
const isTooWide = (): boolean => viewScale() < LAUNCHES_FROM;
export const readLaunches = (box: Box): Reading<readonly Spot[]> =>
  isTooWide() ? ready([]) : viewFeed().launches(box);
/** The launches of the view and their hours, as far as they are shown. */
export const launchReadings = (): readonly Reading<unknown>[] =>
  isTooWide() ? [] : [viewFeed().launches(viewBox()), launchHoursReading(mapHour())];
const MAX = 260;
/** The Tab key stops at this many launches. The list of launches has all of them. */
export const TAB_STOPS = 12;

export interface Shown {
  readonly spot: Spot;
  readonly assessment: Assessment;
}
let inView: readonly Shown[] = [];
export const launchesInView = (): readonly Shown[] => inView;
/** Order of the last complete hour. Marks keep it while the next hour loads. */
let places: ReadonlyMap<string, number> = new Map();

const first = (is: boolean): number => (is ? 0 : 1);
/** After the last hour of the maps this many launches load their own forecast, the ones nearest to the middle of the map. */
const OWN = { phone: 12, wide: 24 };
/** The launches without map data that have their own forecast: these, and those of a list on the screen. */
function withForecast(spots: readonly Spot[], t: number): (spot: Spot) => boolean {
  if (isMapMoving() || isSavingData()) return hasWeek;
  const { x, y } = S.map;
  const near = spots
    .filter(spot => launchHour(spot, t) === null)
    .sort(by(({ at }) => Math.hypot(at[0] - x, at[1] - y)))
    .slice(0, isWide() ? OWN.wide : OWN.phone);
  const ids = new Set(near.map(({ id }) => id));
  return spot => ids.has(spot.id) || hasWeek(spot);
}

/** Updates the launches in view, which are those that `isIn` accepts: the open one first, then saved ones, then by the call. */
export function updateLaunches(isIn: (at: Pos) => boolean): readonly Shown[] {
  const open = S.site;
  const all = valueOf(readLaunches(viewBox())) ?? [];
  const t = mapHour();
  const isMissing = open?.kind === 'launch' && !all.some(({ id }) => id === open.id);
  const spots = (isMissing ? [...all, open] : all).filter(({ at }) => isIn(at));
  const mayLoad = withForecast(spots, t);
  const shown = spots.map((spot): Shown => ({
    spot,
    assessment: assessOne(spot, t, launchHour(spot, t), () => mayLoad(spot))
  }));
  const saved = new Set(S.saved.map(({ id }) => id));
  const isWaiting = shown.some(({ assessment }) => assessment.call.waiting);
  const byPriority = by<Shown>(
    ({ spot }) => first(spot.id === open?.id),
    ({ spot }) => first(saved.has(spot.id))
  );
  const byLast = by<Shown>(({ spot }) => places.get(spot.id) ?? MAX);
  inView = shown.sort((a, b) => byPriority(a, b) || (isWaiting ? byLast : bestFirst)(a, b)).slice(0, MAX);
  if (!isWaiting) places = new Map(inView.map(({ spot }, i) => [spot.id, i]));
  return inView;
}
