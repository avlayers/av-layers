/** Launches in view with their calls for the hour, most important first. */
import { choiceKey, known, ready, valueOf, type Reading } from '@av/feed';
import type { Box, Pos, Spot } from '@av/pilot';
import type { Hour } from '@av/air';
import { by } from '@av/air/math';
import {
  assessNow,
  assessPin,
  bestFirst,
  chosen,
  dataVersion,
  detailVersion,
  fullHour,
  inSteps,
  isOnline,
  launchHoursReading,
  limitsKey,
  openPlace,
  S,
  viewBox,
  viewFeed,
  viewScale,
  type Assessment
} from '@av/state';
import { mapHour } from './tools.ts';

const EMPTY: readonly Spot[] = [];
/** Launches are shown from this scale on, px per unit. */
const LAUNCHES_FROM = 0.16;
export const isTooWide = (): boolean => viewScale() < LAUNCHES_FROM;
export const readLaunches = (box: Box): Reading<readonly Spot[]> =>
  isTooWide() ? ready(EMPTY) : viewFeed().launches(box);
/** The launches of the view and their hours, as far as they are shown. */
export const launchReadings = (t: number): readonly Reading<unknown>[] =>
  isTooWide() ? [] : [viewFeed().launches(viewBox()), launchHoursReading(t)];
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

interface Assessed {
  readonly all: readonly Spot[];
  readonly hours: ReadonlyMap<string, Hour | null> | null | undefined;
  readonly ms: number;
  readonly choice: string;
  readonly limits: string;
  readonly version: number;
  readonly detail: number;
  readonly online: boolean;
  readonly open: Spot | null;
  readonly saved: readonly Spot[];
  readonly visited: readonly Spot[];
  readonly chosenId: string | undefined;
  readonly list: readonly Shown[];
}
let assessed: Assessed | null = null;
const sameInputs = (a: Assessed, b: Omit<Assessed, 'list'>): boolean =>
  a.all === b.all &&
  a.hours === b.hours &&
  a.ms === b.ms &&
  a.choice === b.choice &&
  a.limits === b.limits &&
  a.version === b.version &&
  a.detail === b.detail &&
  a.online === b.online &&
  a.open === b.open &&
  a.saved === b.saved &&
  a.visited === b.visited &&
  a.chosenId === b.chosenId;

const first = (is: boolean): number => (is ? 0 : 1);
/** Updates the launches in view, which are those that `isIn` accepts: the open one first, then saved ones, then by the call. */
export function updateLaunches(isIn: (at: Pos) => boolean): readonly Shown[] {
  const t = mapHour();
  if (!S.map.launches) {
    const shown = openPlace(S);
    inView = shown?.kind === 'launch' && isIn(shown.at) ? [{ spot: shown, assessment: assessNow(shown, t) }] : [];
    return inView;
  }
  const all = valueOf(readLaunches(inSteps(viewBox()))) ?? EMPTY;
  const hours = known(launchHoursReading(t));
  const open = S.site;
  /* the launch with the ring is never cut */
  const chosenId = S.lastSite?.id ?? S.standInSite?.id;
  const inputs = {
    all,
    hours,
    ms: fullHour(t),
    choice: choiceKey(chosen()),
    limits: limitsKey(),
    version: dataVersion(),
    detail: detailVersion(),
    online: isOnline(),
    open,
    saved: S.saved,
    visited: S.visited,
    chosenId
  };
  if (assessed && sameInputs(assessed, inputs)) {
    inView = assessed.list.filter(({ spot }) => isIn(spot.at));
    for (const { assessment } of inView) assessment.keepPending?.();
    return inView;
  }
  const isMissing = open?.kind === 'launch' && !all.some(({ id }) => id === open.id);
  const spots = isMissing ? [...all, open] : all;
  const shown = spots.map((spot): Shown => ({ spot, assessment: assessPin(spot, t, hours) }));
  const saved = new Set(S.saved.map(({ id }) => id));
  const isWaiting = shown.some(({ assessment }) => assessment.call.waiting);
  const byPriority = by<Shown>(
    ({ spot }) => first(spot.id === open?.id),
    ({ spot }) => first(saved.has(spot.id)),
    ({ spot }) => first(spot.id === chosenId)
  );
  const byLast = by<Shown>(({ spot }) => places.get(spot.id) ?? places.size);
  const sorted = shown.sort((a, b) => byPriority(a, b) || (isWaiting ? byLast : bestFirst)(a, b));
  if (!isWaiting) {
    places = new Map(sorted.map(({ spot }, i) => [spot.id, i]));
    assessed = { ...inputs, list: sorted };
  } else {
    assessed = null;
  }
  inView = sorted.filter(({ spot }) => isIn(spot.at));
  return inView;
}
