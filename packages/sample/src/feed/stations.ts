/** Wind stations: the forecast at each of them, slightly stronger and with noise, so measured wind and forecast differ. */
import { blank, ready, unserved, type Reading, type Seen } from '@av/feed';
import { xy, type Box, type Observation, type Station } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { KMH, polar } from '@av/sky/math';
import { STATION_KIND, STATIONS } from '../region.ts';
import type { Weather } from '../weather/index.ts';
import { steady } from '../weather/random.ts';
import { local, type Outside } from './outside.ts';
import { inBox } from './places.ts';

/** Minutes since the last reading of each station, in the order of the list. */
const AGES = [2, 1, 3, 1, 9, 2, 1, 3, 13, 2, 1, 2, 4, 1, 3, 2, 190, 1, 2];
/** Hour of the first reading of a day. There is one every ten minutes. */
const FIRST_HOUR = 6;
const AN_HOUR = 6;
/** Slower wind has no direction, km/h. */
const CALM = 2;
/** Greatest number of cached answers of each kind. */
const MAX = 40;

export function createStations(outside: Outside, weather: () => Weather) {
  const { clock } = outside;
  const all = STATIONS.map(([id, name, lat, lon, z], n) => ({
    station: { id, name, lat, lon, z, kind: STATION_KIND },
    at: xy(lat, lon),
    height: z,
    seed: n,
    age: AGES[n % AGES.length]! / 60
  }));
  const measured = ({ at, height, seed }: (typeof all)[number], t: number): Observation => {
    const [x, y] = local(at);
    const reading = Math.floor(t * AN_HOUR + 1e-6);
    const a = steady(seed + 1, reading);
    const b = steady(seed + 9, reading * 1.7);
    const [east, south] = weather().wind(x, y, height + 15, t);
    const { speed: forecast, from } = polar(east, -south);
    const speed = Math.max(0, forecast * (1 + 0.34 * (a - 0.32)) + 1.8 * a);
    return {
      speed: speed / KMH,
      gust: (speed * (1.28 + 0.4 * b) + 3 + 4 * b) / KMH,
      from: speed < CALM ? null : (from + 34 * (b - 0.5) + 360) % 360,
      at: clock.ms(t)
    };
  };
  const shut = (): Reading<never> | null => {
    if (outside.net === 'off') return blank('offline');
    return outside.gaps ? unserved('live-wind') : null;
  };
  const inView = new Cache<string, readonly Seen[]>(MAX);
  const days = new Cache<string, readonly Observation[]>(MAX);
  /** The readings of a day so far. */
  function dayOf(id: string): readonly Observation[] {
    const own = all.find(({ station }) => station.id === id);
    const length = own ? Math.floor((clock.now - FIRST_HOUR) * AN_HOUR) + 1 : 0;
    return Array.from({ length }, (_, i) => measured(own!, FIRST_HOUR + i / AN_HOUR));
  }
  return {
    now(view: Box): Reading<readonly Seen[]> {
      const list = all.filter(inBox(view));
      const make = () => list.map(one => ({ station: one.station, now: measured(one, clock.now - one.age) }));
      return shut() ?? ready(inView.of(list.map(({ station }) => station.id).join(), make));
    },
    today: ({ id }: Station): Reading<readonly Observation[]> => shut() ?? ready(days.of(id, () => dayOf(id)))
  };
}
