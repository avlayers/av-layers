/**
 * The feed with sample data. With `gaps: true` the data that no server supplies yet are missing, as in the live feed; without it all
 * data are there, so a view can be checked both ways.
 */
import { LOADING, mapReading, ready, unserved, type AirColumn, type Airspace, type Feed } from '@av/feed';
import { latLon, xy, type Pos } from '@av/pilot';
import { Cache } from '@av/sky/cache';
import { createAreas } from '../areas.ts';
import { reliefFrom, type SampleAssets } from '../ground.ts';
import { AIRSPACE } from '../region.ts';
import { waveCut } from '../wave.ts';
import type { Version } from '../weather/days.ts';
import { Weather } from '../weather/index.ts';
import { terrainOf } from '../weather/terrain.ts';
import { createLaunchHours } from './launches.ts';
import { createMaps } from './maps.ts';
import { isInside, Outside, type Conditions } from './outside.ts';
import { createPlaces } from './places.ts';
import { createRuns } from './runs.ts';
import { createStations } from './stations.ts';
import { createWeeks } from './weeks.ts';

/** 10:00 on the first day of the sample, Thursday 13 August 2026. */
const SAMPLE_NOW = Date.UTC(2026, 7, 13, 8, 6);
/** Units between the forecasts along a line: about 2 km. */
const ALONG = 28;
/** Greatest number of cached versions of the weather, and of sections. */
const MAX_TELLINGS = 8;
const MAX_CUTS = 80;
const onGrid = ([x, y]: Pos): Pos => [Math.round(x / ALONG) * ALONG, Math.round(y / ALONG) * ALONG];

export interface SampleOptions extends Partial<Conditions> {
  readonly assets: SampleAssets;
  readonly now?: number;
}
export interface SampleFeed extends Feed {
  /** Changes the simulated servers and calls the listeners. */
  set(conditions: Partial<Conditions>): void;
}
const ZONES: readonly Omit<Airspace, 'hours'>[] = AIRSPACE.map(({ name, kind, cls, lo, hi, ring }) => ({
  id: name,
  name,
  kind,
  cls,
  floor: { metres: lo, overGround: lo === 0 },
  ceiling: { metres: hi, overGround: false },
  rings: [ring.map(([lat, lon]) => xy(lat, lon))]
}));

export function createSampleFeed({ assets, now = SAMPLE_NOW, ...conditions }: SampleOptions): SampleFeed {
  const outside = new Outside(now, conditions);
  const { clock } = outside;
  const relief = reliefFrom(assets.heights);
  const terrain = terrainOf(relief);
  const tellings = new Cache<string, Weather>(MAX_TELLINGS);
  const weather = (version: Version): Weather =>
    tellings.of(version, () => new Weather(terrain, assets.valleys, version));

  const phone = createAreas(clock.ms(0), () => {
    if (outside.net === 'off') forget();
    outside.tell();
  });
  const runs = createRuns(outside);
  const weeks = createWeeks({ outside, runs, areas: () => phone.now(now), weather });
  const maps = createMaps(outside, weather);
  const places = createPlaces(outside, relief, assets.map);
  const { clear: forgetHours, ...hours } = createLaunchHours({ outside, maps, places, weeks });
  const stations = createStations(outside, () => weather(''));
  const cuts = new Cache<string, readonly AirColumn[]>(MAX_CUTS);
  const forget = (): void => {
    weeks.clear();
    forgetHours();
  };
  const set: SampleFeed['set'] = to => {
    outside.change(to);
    forget();
    outside.tell();
  };

  return {
    invented: true,
    subscribe: listener => outside.subscribe(listener),
    retry: () => set({ net: 'on' }),
    set,
    get online() {
      return outside.net !== 'off';
    },

    clock: () => clock,
    runs: place => outside.shut(place) ?? ready(runs.all()),
    week: (place, choice) => outside.shut(place) ?? ready(weeks.at(place, choice)),
    along(points, choice) {
      const way = points.map(latLon);
      const at = (point: Pos, ms: number) => {
        const place = latLon(onGrid(point));
        return isInside(place) ? (weeks.at(place, choice).at(ms) ?? null) : null;
      };
      return outside.shut(way.find(place => !isInside(place)) ?? way[0]) ?? ready({ at });
    },
    cut(from, to, ms, choice) {
      const t = clock.t(ms);
      const over = maps.over(t, choice);
      if (over.state === 'ready' && outside.gaps) return unserved('wave');
      const { model, before = 0 } = choice;
      const key = [t, model, before, ...from, ...to].join('|');
      return mapReading(over, air => cuts.of(key, () => waveCut(air, relief, from, to, t)));
    },

    ...hours,
    launches: view => (outside.net === 'loading' ? LOADING : ready(places.inView(view))),
    spot: places.spot,
    landing: places.landing,
    landings: places.landings,
    lift: places.lift,
    find: places.find,
    get finds() {
      return places.finds;
    },

    relief: () => ready(relief),
    field: (id, ms, _view, choice) => maps.field(id, clock.t(ms), choice),
    wind: (height, ms, _view, choice) => maps.wind(height, clock.t(ms), choice),
    lines: (id, ms, _view, choice) => maps.lines(id, clock.t(ms), choice),
    airspace: () =>
      ready(ZONES.map(zone => ({ ...zone, hours: outside.gaps ? unserved('airspace-hours') : ready('H24') }))),

    areas: () => (outside.gaps ? unserved('areas') : ready(phone.now(now))),
    stations: stations.now,
    observed: stations.today
  };
}
