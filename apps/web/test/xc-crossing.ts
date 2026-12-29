/** Fixtures for XC route tests, including a date-line-crossing task with wrapping terrain/weather/airspace. */
import { blank, LOADING, mapReading, ready, type Feed, type Run, type XcEstimate } from '@av/feed';
import { kmh, routeLine, xy, type Pos } from '@av/pilot';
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

export const unflyableEstimate = (unflyableReason: XcEstimate['unflyableReason']): XcEstimate => ({
  from: { model: 'icon-d2', name: 'ICON-D2', cycle: 0 },
  polar: 'pg-sport',
  trimSpeedMps: kmh(39),
  localSolarDate: '2026-08-14',
  recommendedMode: null,
  routes: [],
  unflyableReason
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
