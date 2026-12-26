/** The hour at the launches of the map and at the places of a list, from map tiles. Each place uses the run of its own forecast. */
import { isOnlyNamed, xy, type Box } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { choiceKey, type Choice, type Standing } from '../feed.ts';
import { known, lackOf, LOADING, mapReading, ready, worstLack, type Reading } from '../reading.ts';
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

/** The hour at each place. Places in the same box with the same run share a request. */
function hoursOf(maps: Maps, all: readonly Standing[], request: Request): readonly Reading<Hour | null>[] {
  const { ms, choice, boxOf, repeat } = request;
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
  return own.map((group, i) =>
    group.state === 'ready' ? settled(mapReading(read.get(group.value)!, at => at(all[i]!))) : group
  );
}

const isEvery = (answers: readonly Reading<unknown>[], state: Reading<unknown>['state']): boolean =>
  answers.length > 0 && answers.every(one => one.state === state);
/** The state of the missing hours. A place outside of every model has none. */
const lackIn = (answers: readonly Reading<unknown>[]): Reading<never> | null =>
  worstLack(answers.map(lackOf).filter(lack => !(lack?.state === 'blank' && lack.why === 'outside')));

const momentOf = (ms: number, choice: Choice): string => `${ms}|${choiceKey(choice)}`;
/** Number of cached answers of each kind. */
const MAX = 20;
export function createLaunchHours(places: Places, maps: () => Maps | null) {
  /* the same object for the same hours */
  const inView = new Cache<string, ReadonlyMap<string, Hour | null>>(MAX);
  const ofLists = new Cache<string, readonly (Hour | null | undefined)[]>(MAX);
  /** Launches with an hour, or with null if there is none. Launches that are missing here are still loading. */
  function launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>> {
    const all = places.launches(view);
    if (all.state !== 'ready') return all;
    const own = maps();
    if (!own) return LOADING;
    const spots = all.value.filter(spot => !isOnlyNamed(spot));
    const repeat = (): unknown => launchHours(view, ms, choice);
    const answers = hoursOf(own, spots, { ms, choice, boxOf: () => view, repeat });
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
    const answers = hoursOf(own, all, { ms, choice, boxOf: squareAt, repeat });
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
