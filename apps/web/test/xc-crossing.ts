/** Fixtures for XC route tests, including a date-line-crossing task with wrapping terrain/weather/airspace. */
import {
  blank,
  LOADING,
  mapReading,
  ready,
  type Feed,
  type Run,
  type XcEstimate,
  type XcUnflyableDetail
} from '@av/feed';
import { IMPERIAL, kmh, METRIC, routeLine, xy, type Pos, type Units } from '@av/pilot';
import { changed, feed } from './app.ts';

export const withRun = (run: Run | null | undefined, offlineAlong = false): Feed =>
  changed({
    week: (...args) => {
      if (run === undefined) return LOADING;
      if (run === null) return blank('offline');
      return mapReading(feed.week(...args), week => ({ ...week, run: () => run }));
    },
    ...(offlineAlong ? { along: () => blank('offline') } : {})
  });

export const UNFLYABLE_CASES = [
  ['hazard', 'Hazard at start'],
  ['no-lift', 'No lift'],
  ['no-daylight', 'Night'],
  ['outside-domain', 'Outside coverage']
] as const;

const NZ_MIXED: Units = { ...IMPERIAL, wind: 'km/h', climb: 'm/s' };
export const UNFLYABLE_DETAIL_CASES: readonly (readonly [
  XcEstimate['unflyableReason'],
  XcUnflyableDetail,
  Units,
  string,
  string | null
])[] = [
  ['hazard', { cause: 'airspace-surface', scope: 'start' }, METRIC, 'Airspace', 'no'],
  ['hazard', { cause: 'airspace-surface', scope: 'corridor' }, METRIC, 'Airspace nearby', 'no'],
  [
    'hazard',
    { cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' },
    IMPERIAL,
    'Airspace 6500 ft',
    'no'
  ],
  [
    'hazard',
    { cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' },
    METRIC,
    'Airspace 1980 m',
    'no'
  ],
  [
    'hazard',
    { cause: 'airspace-ceiling', scope: 'start', ceilingM: 1981, ceilingDatum: 'MSL' },
    NZ_MIXED,
    'Airspace 6500 ft',
    'no'
  ],
  ['hazard', { cause: 'airspace-ceiling', scope: 'start', flightLevel: 75 }, METRIC, 'Airspace FL75', 'no'],
  [
    'hazard',
    { cause: 'airspace-ceiling', scope: 'start', ceilingM: 152, ceilingDatum: 'AGL' },
    IMPERIAL,
    'Airspace 500 ft AGL',
    'no'
  ],
  ['hazard', { cause: 'storm', scope: 'start' }, METRIC, 'Thunderstorm', 'no'],
  ['hazard', { cause: 'storm', scope: 'corridor' }, METRIC, 'Storms nearby', 'no'],
  ['hazard', { cause: 'rain', scope: 'start' }, METRIC, 'Rain', 'no'],
  ['hazard', { cause: 'rain', scope: 'corridor' }, METRIC, 'Rain nearby', 'no'],
  ['hazard', { cause: 'low-cloud', scope: 'start' }, METRIC, 'Low cloud', 'no'],
  ['hazard', { cause: 'low-cloud', scope: 'corridor' }, METRIC, 'Low cloud nearby', 'no'],
  ['hazard', { cause: 'gusts', scope: 'start', windMps: kmh(60) }, METRIC, 'Gusts 60 km/h', 'no'],
  ['hazard', { cause: 'gusts', scope: 'start', windMps: kmh(60) }, IMPERIAL, 'Gusts 38 mph', 'no'],
  ['hazard', { cause: 'gusts', scope: 'start', windMps: kmh(60) }, { ...METRIC, wind: 'm/s' }, 'Gusts 16.7 m/s', 'no'],
  ['hazard', { cause: 'gusts', scope: 'start', windMps: kmh(60) }, NZ_MIXED, 'Gusts 60 km/h', 'no'],
  ['hazard', { cause: 'gusts', scope: 'corridor', windMps: kmh(65) }, METRIC, 'Gusts nearby', 'no'],
  [
    'hazard',
    { cause: 'gusts', scope: 'start', windMps: kmh(61), validTime: '2026-08-13T11:00:00.000Z' },
    METRIC,
    'Gusts 61 km/h · 13:00',
    'no'
  ],
  ['hazard', { cause: 'wind-aloft', scope: 'start', windMps: kmh(65) }, METRIC, 'Wind aloft 65 km/h', 'no'],
  ['hazard', { cause: 'wind-aloft', scope: 'start', windMps: kmh(65) }, IMPERIAL, 'Wind aloft 40 mph', 'no'],
  ['hazard', { cause: 'wind-aloft', scope: 'corridor', windMps: kmh(72) }, METRIC, 'Wind aloft nearby', 'no'],
  ['hazard', { cause: 'hazard', scope: 'corridor' }, METRIC, 'Hazard nearby', 'no'],
  ['no-lift', { cause: 'low-top', scope: 'start' }, METRIC, 'Low top', null],
  ['no-lift', { cause: 'no-lift', scope: 'start' }, METRIC, 'No lift', null],
  ['no-lift', { cause: 'no-route', scope: 'corridor' }, METRIC, 'No XC route', null],
  ['unavailable', { cause: 'unavailable' }, METRIC, 'No forecast', null],
  ['outside-domain', { cause: 'outside-domain' }, METRIC, 'Outside coverage', null],
  ['no-daylight', { cause: 'no-daylight' }, METRIC, 'Night', null]
];

export const unflyableEstimate = (
  unflyableReason: XcEstimate['unflyableReason'],
  unflyableDetail?: XcEstimate['unflyableDetail']
): XcEstimate => ({
  from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0, forced: 0 },
  polar: 'pg-sport',
  trimSpeedMps: kmh(39),
  localSolarDate: '2026-08-14',
  recommendedMode: null,
  routes: [],
  unflyableReason,
  ...(unflyableDetail && { unflyableDetail })
});

export const mismatchRuns = (orig: Run) =>
  [
    ['Auto switch', { ...orig, model: 'gfs', name: 'GFS' }, true],
    ['new cycle', { ...orig, cycle: orig.cycle + 3_600_000 }, true],
    ['replacement build', { ...orig, buildId: 'replacement' }, true],
    ['loading', undefined, false],
    ['missing data', null, false]
  ] as const;

const CROSSING_ORIGIN = { lat: 65.9, lon: 179.9 } as const;
const CROSSING_TURN = { lat: 65.9, lon: -179.9 } as const;
const CROSSING_RUN: Run = {
  model: 'gfs',
  name: 'GFS',
  cycle: 0,
  forced: 0,
  buildId: 'gfs-dl-1',
  gridKm: 28,
  start: 0,
  end: 1e15,
  mapUntil: 1e15,
  late: false
};

/** Feed serving a closed out-and-return XC task across ±180° with terrain and weather on both sides. */
export function crossingFeed(startMs: number): Feed {
  const sampleAt = xy(47.1451, 11.3078);
  const samplePlace = { lat: 47.1451, lon: 11.3078 };
  const pts = routeLine([CROSSING_ORIGIN, CROSSING_TURN, CROSSING_ORIGIN]);
  const estimate: XcEstimate = {
    from: CROSSING_RUN,
    polar: 'pg-sport',
    trimSpeedMps: kmh(39),
    localSolarDate: '2026-08-14',
    recommendedMode: 'oar',
    unflyableReason: null,
    routes: [
      {
        mode: 'oar',
        closed: true,
        metres: 18_180,
        xcMultiplier: 1.2,
        xcPoints: 21.8,
        legShares: [0.5, 0.5],
        legSpeeds: [kmh(20), kmh(22)],
        launchDwellS: 300,
        startMs,
        arrivalMs: startMs + 3_600_000,
        averageSpeedMps: kmh(21),
        cruxClearanceM: 500,
        meanClimbMps: 2.0,
        robustLate30m: true,
        domainClipped: false,
        turnpoints: [
          { at: pts[0]!, name: 'Anadyr', groundM: 420 },
          { at: pts[1]!, name: 'Far Turn', groundM: 610 },
          { at: pts[2]!, name: 'Anadyr', groundM: 420 }
        ]
      }
    ]
  };
  const baseWeek = feed.week(samplePlace, { model: null });
  const baseAlong = feed.along([sampleAt, xy(47.2, 11.35)], { model: null }, startMs);
  return changed({
    xcRoutes: () => ready(estimate),
    relief: () => ready({ at: (x: number) => (x > 368_640 ? 610 : 420), step: 30, finest: true }),
    airspace: () => ready([]),
    launches: () => ready([]),
    week: () => mapReading(baseWeek, week => ({ ...week, run: () => CROSSING_RUN })),
    along: () => mapReading(baseAlong, along => ({ at: (_at: Pos, ms: number) => along.at(sampleAt, ms) })),
    hoursAt: (places, ms, choice) =>
      feed.hoursAt(
        places.map(() => samplePlace),
        ms,
        choice
      )
  });
}
