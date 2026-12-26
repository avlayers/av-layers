/**
 * The hour at the launches of the map and at the places of a list: from map tiles, and after the last hour of the maps from the profiles of the
 * model. Each place uses the run of its own forecast.
 */
import { isOnlyNamed, xy, type Box } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { by, mix } from '@av/sky/math';
import { choiceKey, type Choice, type Standing } from '../feed.ts';
import { known, lackOf, LOADING, mapReading, ready, worstLack, type Reading } from '../reading.ts';
import type { CellHours } from './cellhours.ts';
import type { Maps } from './maps/index.ts';
import type { MapFrame } from './maps/source.ts';
import type { Places } from './places/index.ts';

/** Side of the squares in which lists are read, units: about 75 km. Larger ones would have averaged winds. */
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
interface Request {
  readonly maps: Maps;
  readonly beyond: CellHours;
  readonly ms: number;
  readonly choice: Choice;
  /** What is loaded around a place. */
  readonly boxOf: (place: Standing) => Box;
  /** Reads the same data from a newer run. */
  readonly repeat: () => unknown;
}
/** Data that are still loading are undefined, and not null. */
const settled = <T>(reading: Reading<T | undefined>): Reading<T> =>
  reading.state === 'ready' && reading.value === undefined ? LOADING : (reading as Reading<T>);

/** A place whose run has no map for the hour. */
const isUnmapped = (answer: Reading<unknown>): boolean => answer.state === 'blank' && answer.gap === 'map-days';
/** The hour at each place. Places in the same box with the same run share a request. */
function hoursOf(all: readonly Standing[], request: Request): readonly Reading<Hour | null>[] {
  const { maps, beyond, ms, choice, boxOf, repeat } = request;
  const groups = new Map<string, Group>();
  const own = all.map(place =>
    mapReading(maps.frameAt(place, ms, choice), (frame): Group => {
      const box = boxOf(place);
      const key = `${frame.name}|${box.join()}`;
      const group = groups.get(key) ?? { box, frame, places: [] };
      groups.set(key, group);
      group.places.push(place);
      return group;
    })
  );
  const read = new Map([...groups.values()].map(group => [group, maps.hours({ ...group, repeat })]));
  const later = all.filter((_, i) => isUnmapped(own[i]!));
  const after = later.length ? beyond(later, ms, choice, repeat) : null;
  return own.map((group, i) => {
    if (group.state === 'ready') return settled(mapReading(read.get(group.value)!, at => at(all[i]!)));
    return after && isUnmapped(group) ? settled(after(all[i]!)) : group;
  });
}

const isEvery = (answers: readonly Reading<unknown>[], state: Reading<unknown>['state']): boolean =>
  answers.length > 0 && answers.every(one => one.state === state);
/** The state of the missing hours. A place outside of every model has none. */
const lackIn = (answers: readonly Reading<unknown>[]): Reading<never> | null =>
  worstLack(answers.map(lackOf).filter(lack => !(lack?.state === 'blank' && lack.why === 'outside')));

const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
/** Number of cached answers of each kind. */
const MAX = 20;
export function createLaunchHours(places: Places, maps: () => Maps | null, beyond: CellHours) {
  /* the same object for the same hours */
  const inView = new Cache<string, ReadonlyMap<string, Hour | null>>(MAX);
  const ofLists = new Cache<string, readonly (Hour | null | undefined)[]>(MAX);
  /** Launches with an hour, or with null if there is none. Launches that are missing here are still loading. */
  function launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>> {
    const all = places.launches(view);
    if (all.state !== 'ready') return all;
    const own = maps();
    if (!own) return LOADING;
    const [x, y] = [mix(view[0], view[2], 0.5), mix(view[1], view[3], 0.5)];
    const spots = all.value
      .filter(spot => !isOnlyNamed(spot))
      .toSorted(by(({ at }) => Math.hypot(at[0] - x, at[1] - y)));
    const repeat = (): unknown => launchHours(view, ms, choice);
    const answers = hoursOf(spots, { maps: own, beyond, ms, choice, boxOf: () => view, repeat });
    if (isEvery(answers, 'loading')) return LOADING;
    const lost = all.value
      .filter(spot => isOnlyNamed(spot) && places.isLost(spot))
      .map(({ id }) => [id, null] as const);
    const read = answers.map((answer, i) => [spots[i]!.id, known(answer)] as const);
    const found = [...lost, ...read].filter((one): one is [string, Hour | null] => one[1] !== undefined);
    const make = () => new Map(found);
    return ready(inView.of(momentOf(ms, choice), make, found.flat()), lackIn(answers));
  }
  function hoursAt(
    all: readonly Standing[],
    ms: number,
    choice: Choice
  ): Reading<readonly (Hour | null | undefined)[]> {
    const own = maps();
    if (!own) return LOADING;
    const repeat = (): unknown => hoursAt(all, ms, choice);
    const answers = hoursOf(all, { maps: own, beyond, ms, choice, boxOf: squareAt, repeat });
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
