/**
 * The feed with sample data. With `gaps: true` the data that no server supplies yet are missing, as in the live feed; without it all
 * data are there, so a view can be checked both ways.
 */
import {
  blank,
  choiceKey,
  LOADING,
  LOADS_NOTHING,
  mapReading,
  ready,
  unserved,
  type AirCut,
  type Airspace,
  type Choice,
  type Feed,
  type Reading,
  type Week
} from '@av/feed';
import { xy, type LatLon, type Pos, type Relief } from '@av/pilot';
import { Cache } from '@av/air/cache';
import { createAreas } from '../areas.ts';
import { reliefFrom, type SampleAssets } from '../ground.ts';
import { AIRSPACE } from '../region.ts';
import { waveCut } from '../wave.ts';
import { dayOf, type Version } from '../weather/days.ts';
import { Weather } from '../weather/index.ts';
import { terrainOf } from '../weather/terrain.ts';
import { createLaunchHours } from './launches.ts';
import { createLines } from './lines.ts';
import { createMaps } from './maps.ts';
import { Outside, type Conditions } from './outside.ts';
import { createPlaces } from './places.ts';
import { createRuns, type Runs } from './runs.ts';
import { createWeeks } from './weeks.ts';
import { createSampleXc } from './xc.ts';

/** 10:00 on the first day of the sample, Thursday 13 August 2026. */
const SAMPLE_NOW = Date.UTC(2026, 7, 13, 8, 6);
/** Greatest number of cached versions of the weather, and of sections. */
const MAX_TELLINGS = 8;
const MAX_CUTS = 80;

export interface SampleOptions extends Partial<Conditions> {
  readonly assets: SampleAssets;
  readonly now?: number;
}
export interface SampleFeed extends Feed {
  /** Changes the simulated servers and calls the listeners. */
  set(conditions: Partial<Conditions>): void;
}
const zonesWith = (hours: Airspace['hours']): readonly Airspace[] =>
  AIRSPACE.map(({ name, kind, cls, lo, hi, ring }) => ({
    id: name,
    name,
    kind,
    cls,
    floor: { metres: lo, overGround: lo === 0 },
    ceiling: { metres: hi, overGround: false },
    rings: [ring.map(([lat, lon]) => xy(lat, lon))],
    hours
  }));
const ZONES = { known: zonesWith(ready('H24')), unserved: zonesWith(unserved('airspace-hours')) };

/** Cuts through the wave: the same object for the same line and hour. */
function createCuts(relief: Relief, runs: Runs) {
  const cuts = new Cache<string, AirCut>(MAX_CUTS);
  return (air: Weather, from: Pos, to: Pos, t: number, choice: Choice): AirCut =>
    cuts.of([t, choiceKey(choice), ...from, ...to].join('|'), () => ({
      run: runs.on(dayOf(t), choice)!,
      columns: waveCut(air, relief, from, to, t)
    }));
}

export function createSampleFeed({ assets, now = SAMPLE_NOW, ...conditions }: SampleOptions): SampleFeed {
  const outside = new Outside(now, conditions);
  const { clock } = outside;
  const relief = reliefFrom(assets.heights);
  const terrain = terrainOf(relief);
  const tellings = new Cache<string, Weather>(MAX_TELLINGS);
  const weather = (version: Version): Weather =>
    tellings.of(version, () => new Weather(terrain, assets.valleys, version));

  const phone = createAreas(clock.ms(0), outside, () => {
    if (outside.net === 'off') forget();
    outside.tell();
  });
  const runs = createRuns(outside);
  const weeks = createWeeks({ outside, runs, areas: () => phone.now(now), weather });
  const maps = createMaps(outside, runs, weather);
  const xc = createSampleXc(outside, runs, maps);
  const places = createPlaces(outside, relief, assets.map);
  const { clear: forgetHours, ...hours } = createLaunchHours({ outside, maps, places, weeks });
  const cutOver = createCuts(relief, runs);
  const lines = createLines(outside, weeks);
  const forget = (): void => {
    weeks.clear();
    lines.clear();
    forgetHours();
  };
  const set: SampleFeed['set'] = to => {
    outside.change(to);
    forget();
    outside.tell();
  };

  const weekAt = (place: LatLon, choice: Choice): Reading<Week> =>
    outside.shut(place) ?? ready(weeks.at(place, choice));
  return {
    invented: true,
    subscribe: listener => outside.subscribe(listener),
    /* it has everything */
    ...LOADS_NOTHING,
    retry: () => set({ net: 'on' }),
    set,
    get online() {
      return outside.net !== 'off';
    },

    clock: () => clock,
    runs: place => outside.shut(place) ?? ready(runs.all()),
    week: weekAt,
    day: weekAt,
    along: lines.along,
    cut(from, to, ms, choice) {
      const t = clock.t(ms);
      const over = maps.over(t, choice);
      if (over.state === 'ready' && outside.gaps) return unserved('wave');
      return mapReading(over, air => cutOver(air, from, to, t, choice));
    },

    ...hours,
    launchWeek: (launch, _among, choice) => weekAt(launch, choice),
    launches: view => (outside.net === 'loading' ? LOADING : ready(places.inView(view))),
    spot: places.spot,
    find: places.find,
    get finds() {
      return places.finds;
    },

    relief: () => ready(relief),
    field: (id, ms, _view, choice) => maps.field(id, clock.t(ms), choice),
    xc: (options, ms, _view, choice) => xc.xc(options, ms, choice),
    xcRoutes: xc.xcRoutes,
    wind: (height, ms, _view, choice) => maps.wind(height, clock.t(ms), choice),
    winds: (ms, _view, choice) => maps.winds(clock.t(ms), choice),
    lines: (id, ms, _view, choice) => maps.lines(id, clock.t(ms), choice),
    airspace: () => ready(outside.gaps ? ZONES.unserved : ZONES.known),
    layerLack(this: Feed | undefined, what, ms, _view, choice) {
      const isOnline = this ? this.online : outside.net !== 'off';
      if (what === 'airspace') return isOnline ? null : blank('offline');
      return maps.lack(what, clock.t(ms), choice) ?? (isOnline ? null : blank('offline'));
    },

    get savesAreas() {
      return !outside.gaps;
    },
    areas: () => (outside.gaps ? unserved('areas') : ready(phone.now(now)))
  };
}
