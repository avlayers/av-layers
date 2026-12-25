/** The hour at launches of the map and at places of a list, out of the map's own tiles. */
import { isBare, xy, type Box, type LatLon, type Pos, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Choice, Standing } from '../feed.ts';
import { known, LOADING, mapReading, ready, type Reading } from '../reading.ts';
import type { Maps } from './maps/index.ts';
import type { Places } from './places/index.ts';

/** Side of the squares that lists of places are read in, world units: about 300 km. */
const GROUP = 4096;
const squareOf = ({ lat, lon }: LatLon): Pos => {
  const [x, y] = xy(lat, lon);
  return [Math.floor(x / GROUP), Math.floor(y / GROUP)];
};
/** What is on its way counts as such, and not as missing. */
const settled = <T>(reading: Reading<T | undefined>): Reading<T> =>
  reading.state === 'ready' && reading.value === undefined ? LOADING : (reading as Reading<T>);

export function createLaunchHours(places: Places, maps: () => Maps | null) {
  /** The hour at one of `all` places. Places that lie together under one run share a read. */
  const hourAt = (place: Standing, all: readonly Standing[], ms: number, choice: Choice): Reading<Hour | null> => {
    const [x, y] = squareOf(place);
    const beside = all.filter(other => {
      const [column, row] = squareOf(other);
      return column === x && row === y;
    });
    const box: Box = [x * GROUP + 1, y * GROUP + 1, (x + 1) * GROUP - 1, (y + 1) * GROUP - 1];
    const answer = maps()?.hours(box, ms, choice, beside, place) ?? LOADING;
    return settled(mapReading(answer, at => at(place)));
  };
  /** Launches with an hour, or with null where there is none. What is missing is on its way. */
  const hoursOf = (
    spots: readonly Spot[],
    view: Box,
    ms: number,
    choice: Choice
  ): Reading<Map<string, Hour | null>> => {
    const answer = maps()?.hours(view, ms, choice, spots) ?? LOADING;
    if (answer.state === 'loading') return answer;
    const at = answer.state === 'ready' ? answer.value : () => null;
    const found = new Map<string, Hour | null>();
    /* where a fine forecast ends inside the view, the launches beyond its border are judged by the one that covers them */
    const beyond: Spot[] = [];
    for (const spot of spots) {
      const hour = at(spot);
      if (hour) found.set(spot.id, hour);
      else if (hour === null) beyond.push(spot);
    }
    for (const spot of beyond) {
      const hour = known(hourAt(spot, beyond, ms, choice));
      if (hour !== undefined) found.set(spot.id, hour);
    }
    return ready(found);
  };
  return {
    launchHours(view: Box, ms: number, choice: Choice): Reading<ReadonlyMap<string, Hour | null>> {
      const all = places.launches(view);
      if (all.state !== 'ready') return all;
      const hours = hoursOf(
        all.value.filter(spot => !isBare(spot)),
        view,
        ms,
        choice
      );
      if (hours.state !== 'ready') return hours;
      for (const { id } of places.lost(all.value)) hours.value.set(id, null);
      return hours;
    },
    hoursAt(all: readonly Standing[], ms: number, choice: Choice): Reading<readonly (Hour | null | undefined)[]> {
      const answers = all.map(place => hourAt(place, all, ms, choice));
      const every = (state: Reading<unknown>['state']) =>
        answers.length > 0 && answers.every(one => one.state === state);
      if (every('blank')) return answers[0] as Reading<never>;
      /* what is there already shows at once; a far place must not hold back the near ones */
      return every('loading') ? LOADING : ready(answers.map(known));
    }
  };
}
