/** The hour at launches of the map and at places of a list, out of the map's own tiles: each from the run that its own page reads. */
import { isBare, xy, type Box } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Choice, Standing } from '../feed.ts';
import { known, LOADING, mapReading, ready, type Reading } from '../reading.ts';
import type { Shot } from './maps/door.ts';
import type { Maps } from './maps/index.ts';
import type { Places } from './places/index.ts';

/** Side of the squares that lists of places are read in, world units: about 300 km. */
const GROUP = 4096;
function squareAt({ lat, lon }: Standing): Box {
  const [x, y] = xy(lat, lon).map(v => Math.floor(v / GROUP) * GROUP) as [number, number];
  return [x + 1, y + 1, x + GROUP - 1, y + GROUP - 1];
}
/** Places that are read together. */
interface Group {
  readonly box: Box;
  readonly shot: Shot;
  readonly places: Standing[];
}
interface Question {
  readonly ms: number;
  readonly choice: Choice;
  /** What is loaded around a place. */
  readonly boxOf: (place: Standing) => Box;
  /** Out of the finest tiles, however wide the box is. */
  readonly isFine: boolean;
  /** Asks the same once more. */
  readonly again: () => unknown;
}
/** What is on its way counts as such, and not as missing. */
const settled = <T>(reading: Reading<T | undefined>): Reading<T> =>
  reading.state === 'ready' && reading.value === undefined ? LOADING : (reading as Reading<T>);

/** The hour at each place. Those that lie in one box and have the same run share a read. */
function hoursOf(maps: Maps, all: readonly Standing[], question: Question): readonly Reading<Hour | null>[] {
  const { ms, choice, boxOf, isFine, again } = question;
  const groups = new Map<string, Group>();
  const own = all.map(place =>
    mapReading(maps.shotAt(place, ms, choice), (shot): Group => {
      const box = boxOf(place);
      const key = `${shot.name}|${box.join()}`;
      const group = groups.get(key) ?? { box, shot, places: [] };
      groups.set(key, group);
      group.places.push(place);
      return group;
    })
  );
  const read = new Map([...groups.values()].map(group => [group, maps.hours({ ...group, isFine, again })]));
  return own.map((group, i) =>
    group.state === 'ready' ? settled(mapReading(read.get(group.value)!, at => at(all[i]!))) : group
  );
}

export function createLaunchHours(places: Places, maps: () => Maps | null) {
  const isEvery = (answers: readonly Reading<unknown>[], state: Reading<unknown>['state']): boolean =>
    answers.length > 0 && answers.every(one => one.state === state);
  /** Launches with an hour, or with null where there is none. What is missing is on its way. */
  function launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>> {
    const all = places.launches(view);
    if (all.state !== 'ready') return all;
    const own = maps();
    if (!own) return LOADING;
    const spots = all.value.filter(spot => !isBare(spot));
    const again = (): unknown => launchHours(view, ms, choice);
    const answers = hoursOf(own, spots, { ms, choice, boxOf: () => view, isFine: false, again });
    if (isEvery(answers, 'loading')) return LOADING;
    const found = new Map(places.lost(all.value).map(({ id }): [string, Hour | null] => [id, null]));
    for (const [i, answer] of answers.entries()) {
      const hour = known(answer);
      if (hour !== undefined) found.set(spots[i]!.id, hour);
    }
    return ready(found);
  }
  function hoursAt(
    all: readonly Standing[],
    ms: number,
    choice: Choice
  ): Reading<readonly (Hour | null | undefined)[]> {
    const own = maps();
    if (!own) return LOADING;
    const again = (): unknown => hoursAt(all, ms, choice);
    const answers = hoursOf(own, all, { ms, choice, boxOf: squareAt, isFine: true, again });
    if (isEvery(answers, 'blank')) return answers[0] as Reading<never>;
    /* what is there already shows at once; a far place must not hold back the near ones */
    return isEvery(answers, 'loading') ? LOADING : ready(answers.map(known));
  }
  return { launchHours, hoursAt };
}
