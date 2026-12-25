/** The hours of one place through the week. */
import { covers, reaches, type Areas, type Choice, type Week } from '@av/feed';
import { xy, type LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { Cache } from '@av/sky/cache';
import { sampleHour } from '../hours.ts';
import { dayOf, type Version } from '../weather/days.ts';
import type { Weather } from '../weather/index.ts';
import { local, type Outside } from './outside.ts';
import { isOutlook, modelOn, versionOf, type Runs } from './runs.ts';

const MAX = 400;
/** The sample has a value for every quarter of an hour. */
export const slotOf = (t: number): number => Math.round(t * 4) / 4;

interface Sources {
  readonly outside: Outside;
  readonly runs: Runs;
  /** The saved areas. */
  areas(): Areas;
  weather(version: Version): Weather;
}
export function createWeeks({ outside, runs, areas, weather }: Sources) {
  const { clock } = outside;
  /** Offline only the saved areas have a forecast. */
  const isOnPhone = (place: LatLon, t: number): boolean => {
    const at = xy(place.lat, place.lon);
    const ms = clock.ms(t);
    return outside.holds(place, t) && areas().list.some(area => reaches(area, ms) && covers(area.extent, at));
  };
  const weekAt = (place: LatLon, choice: Choice): Week => {
    const [x, y] = local(xy(place.lat, place.lon));
    const hours = new Map<number, Hour>();
    return {
      run: ms => runs.on(dayOf(clock.t(ms)), choice),
      at(ms) {
        const slot = slotOf(clock.t(ms));
        const day = dayOf(slot);
        const id = runs.on(day, choice) && modelOn(day, choice);
        if (!id || (outside.net === 'off' && !isOnPhone(place, slot))) return null;
        const cached = hours.get(slot);
        if (cached) return cached;
        const hour = sampleHour(weather(versionOf(id, day, choice)), {
          x,
          y,
          t: slot,
          at: clock.ms(slot),
          rough: isOutlook(day)
        });
        hours.set(slot, hour);
        return hour;
      }
    };
  };
  const kept = new Cache<string, Week>(MAX);
  return {
    at(place: LatLon, choice: Choice): Week {
      const { model, before = 0 } = choice;
      const key = [place.lat.toFixed(4), place.lon.toFixed(4), model, before, outside.net === 'off'].join('|');
      return kept.of(key, () => weekAt(place, choice));
    },
    clear: () => kept.clear()
  };
}
export type Weeks = ReturnType<typeof createWeeks>;
