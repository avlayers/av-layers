/**
 * The hour at the launches of the map and at the places of a list: like on their pages, or for many launches from their files, or else from the
 * tiles of the map. Each place uses the run of its own forecast.
 */
import { isOnlyNamed, xNear, type Box } from '@av/pilot';
import type { Hour } from '@av/air';
import { Cache } from '@av/air/cache';
import { by, mix } from '@av/air/math';
import { choiceKey, type Choice, type Standing } from '../feed.ts';
import { known, lackOf, LOADING, mapReading, ready, valueOf, worstLack, type Reading } from '../reading.ts';
import { standIn } from '../standin.ts';
import type { LaunchFiles } from './launchfiles.ts';
import type { Maps } from './maps/index.ts';
import type { MapFrame } from './maps/source.ts';
import type { PlaceHours, PlacesAt } from './placehours.ts';
import type { Places } from './places/index.ts';
import type { RequestCache } from './requests.ts';

interface Sources {
  readonly requests: RequestCache;
  /** Null until their code has loaded. */
  readonly maps: () => Maps | null;
  readonly files: LaunchFiles;
  readonly single: PlaceHours;
}
interface Request extends PlacesAt {
  readonly places: readonly Standing[];
  /** The map, which is read at places `step` world units apart. */
  readonly view: Box;
  readonly step: number;
}
type HourThere = Hour | null | undefined;

/** A place whose run has no map for the hour. */
const isUnmapped = (answer: Reading<unknown>): boolean => answer.state === 'blank' && answer.gap === 'map-days';
/** From the tiles of the map, and after its last hour like on the page of each launch. Launches with the same run share a request. */
function hoursFromTiles(maps: Maps, single: PlaceHours, request: Request): readonly Reading<HourThere>[] {
  const { places, ms, choice, view: box, step, repeat } = request;
  const frames = places.map(place => maps.frameAt(place, ms, choice));
  const groups = new Map<string, { readonly frame: MapFrame; readonly places: Standing[] }>();
  places.forEach((place, i) => {
    const frame = valueOf(frames[i]!);
    if (!frame) return;
    const group = groups.get(frame.name) ?? { frame, places: [] };
    groups.set(frame.name, group);
    group.places.push(place);
  });
  const read = new Map([...groups].map(([name, group]) => [name, maps.hours({ ...group, box, step, repeat })]));
  const later = places.filter((_, i) => isUnmapped(frames[i]!));
  const after = new Map(single.hoursAt({ ...request, places: later }).map((hour, i) => [later[i]!, hour]));
  return frames.map((frame, i) => {
    if (frame.state === 'ready') return mapReading(read.get(frame.value.name)!, at => at(places[i]!));
    return after.get(places[i]!) ?? frame;
  });
}
/** The hour at the launches of the map. Those in a few cells are read like their pages, so both have the same values. */
function hoursOf({ maps, files, single }: Sources, request: Request): readonly Reading<HourThere>[] {
  const { places } = request;
  if (single.areFew(request)) return single.hoursAt(request);
  const told = files.hoursAt(request);
  const others = places.filter((_, i) => !told[i]);
  const own = maps();
  const read = own ? hoursFromTiles(own, single, { ...request, places: others }) : others.map(() => LOADING);
  const rest = new Map(others.map((place, i) => [place, read[i]!]));
  return places.map((place, i) => told[i] ?? rest.get(place)!);
}
/** Greatest number of hours that stand in for others. */
const KEPT = 4000;
/** While an hour loads, the last known one of the same moment stands in for it, for example the one from tiles. */
function createStandIns() {
  const last = new Cache<string, Hour>(KEPT);
  return (reading: Reading<HourThere>, { lat, lon }: Standing, moment: string): Reading<Hour | null> => {
    const hour = known(reading);
    if (hour === null) return reading as Reading<null>;
    const key = `${moment}|${lat},${lon}`;
    const held = last.get(key);
    if (hour === undefined) {
      const previous = standIn(held);
      return previous ? ready(previous, LOADING) : LOADING;
    }
    if (held !== hour) last.put(key, hour);
    return reading as Reading<Hour>;
  };
}

const isEvery = (answers: readonly Reading<unknown>[], state: Reading<unknown>['state']): boolean =>
  answers.length > 0 && answers.every(one => one.state === state);
/** The state of the missing hours. A place outside of every model has none. */
const lackIn = (answers: readonly Reading<unknown>[]): Reading<never> | null =>
  worstLack(answers.map(lackOf).filter(lack => !(lack?.state === 'blank' && lack.why === 'outside')));

const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
/** Number of cached answers of each kind. */
const MAX = 20;
export function createLaunchHours(places: Places, sources: Sources) {
  /* the same object for the same hours */
  const inView = new Cache<string, ReadonlyMap<string, Hour | null>>(MAX);
  const ofLists = new Cache<string, readonly (Hour | null | undefined)[]>(MAX);
  const orLast = createStandIns();
  /** The hours that are read, with stand-ins for those that are loading. */
  const complete = (hours: readonly Reading<HourThere>[], { places: all, ms, choice }: PlacesAt) => {
    const moment = momentOf(ms, choice);
    return hours.map((reading, i) => orLast(reading, all[i]!, moment));
  };
  /** Launches with an hour, or with null if there is none. Launches that are missing here are still loading. */
  function launchHours(
    view: Box,
    ms: number,
    choice: Choice,
    step = 0,
    heldOnly = false
  ): Reading<ReadonlyMap<string, Hour | null>> {
    const repeat = () => launchHours(view, ms, choice, step);
    if (heldOnly) return sources.requests.peek(repeat);
    const all = places.launches(view);
    if (all.state !== 'ready') return all;
    const [x, y] = [mix(view[0], view[2], 0.5), mix(view[1], view[3], 0.5)];
    const spots = all.value
      .filter(spot => !isOnlyNamed(spot))
      .toSorted(by(({ at }) => Math.hypot(xNear(at[0], x) - x, at[1] - y)));
    const request = { places: spots, ms, choice, view, step, repeat };
    const answers = complete(hoursOf(sources, request), request);
    if (isEvery(answers, 'loading')) return LOADING;
    const lost = all.value
      .filter(spot => isOnlyNamed(spot) && places.isLost(spot))
      .map(({ id }) => [id, null] as const);
    const seen = answers.map((answer, i) => [spots[i]!.id, known(answer)] as const);
    const found = [...lost, ...seen].filter((one): one is [string, Hour | null] => one[1] !== undefined);
    const make = () => new Map(found);
    return ready(inView.of(momentOf(ms, choice), make, found.flat()), lackIn(answers));
  }
  function hoursAt(
    all: readonly Standing[],
    ms: number,
    choice: Choice
  ): Reading<readonly (Hour | null | undefined)[]> {
    const repeat = (): unknown => hoursAt(all, ms, choice);
    const request = { places: all, ms, choice, repeat };
    const answers = complete(sources.single.hoursAt(request), request);
    if (isEvery(answers, 'blank')) return answers[0] as Reading<never>;
    /* loaded places are shown at once, and do not wait for places far away */
    if (isEvery(answers, 'loading')) return LOADING;
    const hours = answers.map(known);
    const key = `${momentOf(ms, choice)}|${all.map(({ lat, lon }) => `${lat},${lon}`).join()}`;
    return ready(
      ofLists.of(key, () => hours, hours),
      lackIn(answers)
    );
  }
  return { launchHours, hoursAt, launchWeek: sources.files.week };
}
