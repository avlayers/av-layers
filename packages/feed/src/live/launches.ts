/**
 * The hour at the launches of the map and at the places of a list: like on their pages, or for many places from the tiles of the map. Each place
 * uses the run of its own forecast.
 */
import { isOnlyNamed, xy, type Box } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { by, mix } from '@av/sky/math';
import { choiceKey, type Choice, type Standing } from '../feed.ts';
import { known, lackOf, LOADING, mapReading, ready, worstLack, type Reading } from '../reading.ts';
import type { Maps } from './maps/index.ts';
import type { MapFrame } from './maps/source.ts';
import type { PlaceHours, PlacesAt } from './placehours.ts';
import type { Places } from './places/index.ts';

/** Side of the squares in which long lists are read, units: about 75 km. Larger ones would have more averaged values. */
const GROUP = 1024;
function squareAt({ lat, lon }: Standing): Box {
  const [x, y] = xy(lat, lon).map(v => Math.floor(v / GROUP) * GROUP) as [number, number];
  return [x + 1, y + 1, x + GROUP - 1, y + GROUP - 1];
}
/** Places that are read together. */
interface Group {
  readonly box: Box;
  readonly frame: MapFrame;
  readonly places: Standing[];
}
interface Sources {
  /** Null until their code has loaded. */
  readonly maps: () => Maps | null;
  readonly single: PlaceHours;
}
interface Request extends PlacesAt {
  readonly places: readonly Standing[];
  /** The tiles that are loaded around a place, for a map that is read at places `step` world units apart. */
  readonly boxOf: (place: Standing) => Box;
  readonly step: number;
}
type HourThere = Hour | null | undefined;

/** A place whose run has no map for the hour. */
const isUnmapped = (answer: Reading<unknown>): boolean => answer.state === 'blank' && answer.gap === 'map-days';
/** From the tiles of the map, and after its last hour like on the page of each place. Places in the same box with the same run share a request. */
function hoursFromTiles(maps: Maps, single: PlaceHours, request: Request): readonly Reading<HourThere>[] {
  const { places, ms, choice, boxOf, step, repeat } = request;
  const groups = new Map<string, Group>();
  const own = places.map(place =>
    mapReading(maps.frameAt(place, ms, choice), (frame): Group => {
      const box = boxOf(place);
      const key = `${frame.name}|${box.join()}`;
      const group = groups.get(key) ?? { box, frame, places: [] };
      groups.set(key, group);
      group.places.push(place);
      return group;
    })
  );
  const read = new Map([...groups.values()].map(group => [group, maps.hours({ ...group, step, repeat })]));
  const later = places.filter((_, i) => isUnmapped(own[i]!));
  const after = new Map(single.hoursAt({ ...request, places: later }).map((hour, i) => [later[i]!, hour]));
  return own.map((group, i) => {
    if (group.state === 'ready') return mapReading(read.get(group.value)!, at => at(places[i]!));
    return after.get(places[i]!) ?? group;
  });
}
/** The hour at each place. The marks of a few places are read like their pages, so both have the same values. */
function hoursOf({ maps, single }: Sources, request: Request): readonly Reading<HourThere>[] {
  if (single.areFew(request)) return single.hoursAt(request);
  const own = maps();
  return own ? hoursFromTiles(own, single, request) : request.places.map(() => LOADING);
}
/** Greatest number of hours that stand in for others. */
const KEPT = 4000;
/** While an hour loads, the last known one of the same moment stands in for it, for example the one from tiles or from another list. */
function createStandIns() {
  const last = new Cache<string, Hour>(KEPT);
  return (reading: Reading<HourThere>, { lat, lon }: Standing, moment: string): Reading<Hour | null> => {
    const hour = known(reading);
    if (hour === null) return reading as Reading<null>;
    const key = `${moment}|${lat},${lon}`;
    const held = last.get(key);
    if (hour === undefined) return held ? ready(held, LOADING) : LOADING;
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
  const read = (request: Request): readonly Reading<Hour | null>[] => {
    const { places: all, ms, choice } = request;
    const moment = momentOf(ms, choice);
    return hoursOf(sources, request).map((reading, i) => orLast(reading, all[i]!, moment));
  };
  /** Launches with an hour, or with null if there is none. Launches that are missing here are still loading. */
  function launchHours(view: Box, ms: number, choice: Choice, step = 0): Reading<ReadonlyMap<string, Hour | null>> {
    const all = places.launches(view);
    if (all.state !== 'ready') return all;
    const [x, y] = [mix(view[0], view[2], 0.5), mix(view[1], view[3], 0.5)];
    const spots = all.value
      .filter(spot => !isOnlyNamed(spot))
      .toSorted(by(({ at }) => Math.hypot(at[0] - x, at[1] - y)));
    const repeat = (): unknown => launchHours(view, ms, choice, step);
    const answers = read({ places: spots, ms, choice, reader: 'map', boxOf: () => view, step, repeat });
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
    const answers = read({ places: all, ms, choice, reader: 'list', boxOf: squareAt, step: 0, repeat });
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
  return { launchHours, hoursAt };
}
