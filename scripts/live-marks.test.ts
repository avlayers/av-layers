import { describe, expect, it } from 'vitest';
import type { Fit, Hour, Level, Risks } from '@av/air';
import { kmh, xy, type Spot } from '@av/pilot';
import {
  formatPlaceSummary,
  summarizePlace,
  type BucketCounts,
  type Observation,
  type PlaceSummary
} from './live-marks.js';

const NOON = Date.UTC(2026, 11, 31, 12, 0);
const HOUR_MS = 3_600_000;
const GROUND = 1000;
const HEIGHTS = [1100, 1300, 1500, 1700, 1900, 2100, 2450, 2800, 3300, 4000];
const QUIET: Risks = { storm: 0, grows: false, showers: 0, gust: 0, wind: 0, lowCloud: false };

function spot(name: string, change: Partial<Spot> = {}): Spot {
  return {
    id: name.toLowerCase().replaceAll(/\s+/g, '-'),
    name,
    area: '',
    lat: 45.8,
    lon: 6.25,
    at: xy(45.8, 6.25),
    alt: 1780,
    sectors: [1, 2, 1, 0, 0, 0, 0, 0] as Fit[],
    guessed: false,
    flat: false,
    faces: 45,
    kind: 'launch',
    closed: false,
    ...change
  };
}

function blow(from: number, speedKmh: number) {
  return {
    u: -Math.sin((from * Math.PI) / 180) * kmh(speedKmh),
    v: -Math.cos((from * Math.PI) / 180) * kmh(speedKmh)
  };
}

interface HourOptions {
  readonly at?: number;
  readonly from?: number;
  readonly speed?: number;
  readonly aloft?: number;
  readonly aloftFrom?: number;
  readonly wet?: readonly (readonly [lo: number, hi: number])[];
  readonly noLevels?: boolean;
  readonly noAloft?: boolean;
  readonly source?: 'page' | 'file' | 'average';
  readonly extra?: Partial<Hour>;
}

function makeHour({
  at = NOON,
  from = 45,
  speed = 10,
  aloft = speed,
  aloftFrom = from,
  wet = [],
  noLevels = false,
  noAloft = false,
  source = 'page',
  extra = {}
}: HourOptions = {}): Hour {
  const heights = noLevels ? [] : noAloft ? HEIGHTS.filter(z => z < 2000) : HEIGHTS;
  const levels: Level[] = heights.map(z => {
    const temp = 15 - (z - GROUND) * 0.0065;
    const isWet = wet.some(([lo, hi]) => z >= lo && z <= hi);
    const wind = z >= 2400 ? blow(aloftFrom, aloft) : blow(from, speed);
    return { z, temp, dew: isWet ? temp : temp - 18, up: 0, ...wind };
  });
  const base: Hour = {
    at,
    hour: 12,
    validAt: at,
    rough: null,
    ground: GROUND,
    pressure: 900,
    temp: source === 'page' ? 15 : null,
    dew: source === 'page' ? 2 : null,
    ...blow(from, speed),
    gust: kmh(speed * 1.2),
    rain: 0,
    storm: 0,
    risks: QUIET,
    cape: 0,
    stars: 3,
    sight: 40_000,
    cover: { all: source === 'file' ? null : wet.length ? 0.9 : 0, low: wet.length ? 0.9 : 0, mid: 0, high: 0 },
    bands: { low: 3400, mid: 7000 },
    lift: { top: 2900, climb: 2, base: null, cloudTop: null, clouds: 'none' },
    levels
  };
  return { ...base, ...extra };
}

function assertBucketReconciles(bucket: BucketCounts): void {
  expect(bucket.total).toBe(bucket.comparable + bucket.missing + bucket.unknown);
  expect(bucket.comparable).toBe(bucket.agree + bucket.optimistic.total + bucket.restrictive.total);
  expect(bucket.optimistic.total).toBe(
    bucket.optimistic['ok->no'].total + bucket.optimistic['care->no'].total + bucket.optimistic['ok->care'].total
  );
  expect(bucket.optimistic.solid).toBe(
    bucket.optimistic['ok->no'].solid + bucket.optimistic['care->no'].solid + bucket.optimistic['ok->care'].solid
  );
  expect(bucket.optimistic.incomplete).toBe(
    bucket.optimistic['ok->no'].incomplete +
      bucket.optimistic['care->no'].incomplete +
      bucket.optimistic['ok->care'].incomplete
  );
  for (const dir of ['ok->no', 'care->no', 'ok->care'] as const) {
    expect(bucket.optimistic[dir].total).toBe(bucket.optimistic[dir].solid + bucket.optimistic[dir].incomplete);
  }
  expect(bucket.restrictive.total).toBe(
    bucket.restrictive['no->ok'] + bucket.restrictive['no->care'] + bucket.restrictive['care->ok']
  );
  expect(bucket.maskedVetoes).toBeLessThanOrEqual(bucket.agree);
}

function assertSummaryReconciles(summary: PlaceSummary): void {
  for (const name of ['map', 'list'] as const) {
    const surface = summary.surfaces[name];
    assertBucketReconciles(surface.totals);
    const sources = Object.values(surface.bySource);
    for (const bucket of sources) assertBucketReconciles(bucket);
    expect(surface.totals.total).toBe(sources.reduce((sum, b) => sum + b.total, 0));
    expect(surface.totals.comparable).toBe(sources.reduce((sum, b) => sum + b.comparable, 0));
    expect(surface.totals.agree).toBe(sources.reduce((sum, b) => sum + b.agree, 0));
    expect(surface.totals.missing).toBe(sources.reduce((sum, b) => sum + b.missing, 0));
    expect(surface.totals.unknown).toBe(sources.reduce((sum, b) => sum + b.unknown, 0));
    expect(surface.totals.optimistic.total).toBe(sources.reduce((sum, b) => sum + b.optimistic.total, 0));
    expect(surface.totals.restrictive.total).toBe(sources.reduce((sum, b) => sum + b.restrictive.total, 0));
    expect(surface.totals.maskedVetoes).toBe(sources.reduce((sum, b) => sum + b.maskedVetoes, 0));
  }
}

describe('live-marks directional summary', () => {
  it('passes cleanly when map and list match detailed pages', () => {
    const launch = spot('Planfait');
    const hour = makeHour({ source: 'page' });
    const run = { model: 'icon-d2', buildId: 'b1' };
    const summary = summarizePlace({
      place: 'Annecy',
      listed: 1,
      checked: 1,
      observations: [
        { surface: 'map', spot: launch, ms: NOON, shown: hour, detailed: hour, detailedRun: run },
        { surface: 'list', spot: launch, ms: NOON, shown: hour, detailed: hour, shownRun: run, detailedRun: run }
      ],
      requests: 4
    });

    assertSummaryReconciles(summary);
    expect(summary.faults).toBe(0);
    expect(summary.totalExamples).toBe(0);
    expect(summary.surfaces.map.bySource['inferred:page'].agree).toBe(1);
    expect(summary.surfaces.list.bySource['inferred:page'].agree).toBe(1);
    const lines = formatPlaceSummary(summary);
    expect(lines.some(line => line.includes('map [inferred:page] 1/1'))).toBe(true);
    expect(lines.some(line => line.includes('list [inferred:page] 1/1'))).toBe(true);
  });

  it('reconciles totals across >10 mismatches, prioritizes a late solid green against No-go, and surfaces masked vetoes', () => {
    const run = { model: 'icon-d2', buildId: '20261231-06z' };
    const observations: Observation[] = [];

    // 1–4: reverse / restrictive directions on map (inferred:average)
    observations.push(
      {
        surface: 'map',
        spot: spot('Rev NoToOk 1'),
        ms: NOON,
        shown: makeHour({ source: 'average', speed: 40 }), // no wind-far
        detailed: makeHour({ source: 'page', speed: 10 }), // ok
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('Rev NoToOk 2'),
        ms: NOON,
        shown: makeHour({ source: 'average', speed: 42 }), // no wind-far
        detailed: makeHour({ source: 'page', speed: 10 }), // ok
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('Rev NoToCare'),
        ms: NOON,
        shown: makeHour({ source: 'average', speed: 40 }), // no wind-far
        detailed: makeHour({ source: 'page', speed: 27, extra: { gust: kmh(30) } }), // care wind
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('Rev CareToOk'),
        ms: NOON,
        shown: makeHour({ source: 'average', speed: 27, extra: { gust: kmh(30) } }), // care wind
        detailed: makeHour({ source: 'page', speed: 10 }), // ok
        detailedRun: run
      }
    );

    // 5–7: ok->care (2 solid, 1 incomplete) on map (inferred:file)
    observations.push(
      {
        surface: 'map',
        spot: spot('OkCare Solid 1'),
        ms: NOON,
        shown: makeHour({ source: 'file', speed: 10 }),
        detailed: makeHour({ source: 'page', speed: 27, extra: { gust: kmh(30) } }),
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('OkCare Solid 2'),
        ms: NOON,
        shown: makeHour({ source: 'file', speed: 10 }),
        detailed: makeHour({ source: 'page', extra: { rain: 0.4 } }),
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('OkCare Incomplete'),
        ms: NOON,
        shown: makeHour({ source: 'file', noAloft: true }), // ok aloft-unchecked (incomplete)
        detailed: makeHour({ source: 'page', extra: { rain: 0.4 } }),
        detailedRun: run
      }
    );

    // 8–9: care->no (1 solid, 1 incomplete) on map (inferred:file)
    observations.push(
      {
        surface: 'map',
        spot: spot('CareNo Solid'),
        ms: NOON,
        shown: makeHour({ source: 'file', extra: { risks: { ...QUIET, lowCloud: true } } }), // care low-cloud (solid)
        detailed: makeHour({ source: 'page', wet: [[1700, 1900]] }), // no in-cloud
        detailedRun: run
      },
      {
        surface: 'map',
        spot: spot('CareNo Incomplete'),
        ms: NOON,
        shown: makeHour({ source: 'file', noAloft: true, extra: { rain: 0.4 } }), // care light-rain (incomplete)
        detailed: makeHour({ source: 'page', extra: { rain: 2.0 } }), // no rain
        detailedRun: run
      }
    );

    // 10: masked veto on map (inferred:file): detailed has BOTH in-cloud and wind-far; shown keeps wind-far (no) but reduces cloud to low-cloud (care)
    observations.push({
      surface: 'map',
      spot: spot('Masked Cloud Veto'),
      ms: NOON,
      shown: makeHour({ source: 'file', speed: 40, extra: { risks: { ...QUIET, lowCloud: true } } }),
      detailed: makeHour({ source: 'page', speed: 40, wet: [[1700, 1900]] }),
      detailedRun: run
    });

    // 11: qualified green (incomplete ok->no) on list (inferred:file), like Stubaital aloft-unchecked vs lee
    observations.push({
      surface: 'list',
      spot: spot('Qualified Green'),
      ms: NOON,
      shown: makeHour({ source: 'file', noAloft: true }), // ok aloft-unchecked (incomplete)
      detailed: makeHour({ source: 'page', aloftFrom: 225, aloft: 30 }), // no lee
      shownRun: run,
      detailedRun: run
    });

    // 12: map unknown on reduced source (missing wind on average tile vs known page) — kept separate from missing and comparable
    observations.push({
      surface: 'map',
      spot: spot('Map Unknown'),
      ms: NOON,
      shown: makeHour({ source: 'average', noLevels: true, extra: { u: null, v: null, gust: null } }), // unknown wind missing, no wind field
      detailed: makeHour({ source: 'page', speed: 10 }),
      detailedRun: null // absent optional provenance
    });

    // 13: clean agreement on list (inferred:page)
    const clean = makeHour({ source: 'page' });
    observations.push({
      surface: 'list',
      spot: spot('Clean List'),
      ms: NOON,
      shown: clean,
      detailed: clean,
      shownRun: run,
      detailedRun: run
    });

    // 14 (LATE — after 10+ other mismatches): solid green against No-go on map (inferred:file)
    observations.push({
      surface: 'map',
      spot: spot('Late Solid Green'),
      ms: NOON + 3 * HOUR_MS,
      shown: makeHour({ at: NOON + 3 * HOUR_MS, source: 'file', speed: 10 }), // solid ok
      detailed: makeHour({ at: NOON + 3 * HOUR_MS, source: 'page', speed: 10, wet: [[1700, 1900]] }), // no in-cloud
      detailedRun: run
    });

    const summary = summarizePlace({
      place: 'Alps, wide',
      listed: 30,
      checked: 14,
      observations,
      requests: 12,
      exampleLimit: 10
    });

    assertSummaryReconciles(summary);

    // Approximate-only differences do not fail the run.
    expect(summary.faults).toBe(0);
    // Total examples exceed the cap of 10, and output is capped at 10.
    expect(summary.totalExamples).toBe(13);
    expect(summary.examples).toHaveLength(10);

    // Late solid green against No-go MUST be ranked #1 ahead of qualified green and all earlier mismatches!
    expect(summary.examples[0]!.spot).toBe('Late Solid Green');
    expect(summary.examples[0]!.direction).toBe('ok->no');
    expect(summary.examples[0]!.completeness).toBe('solid');
    expect(summary.examples[1]!.spot).toBe('Qualified Green');
    expect(summary.examples[1]!.direction).toBe('ok->no');
    expect(summary.examples[1]!.completeness).toBe('incomplete');

    // Surface separation & source split
    const mapFile = summary.surfaces.map.bySource['inferred:file'];
    expect(mapFile.optimistic['ok->no']).toEqual({ total: 1, solid: 1, incomplete: 0 });
    expect(mapFile.optimistic['care->no']).toEqual({ total: 2, solid: 1, incomplete: 1 });
    expect(mapFile.optimistic['ok->care']).toEqual({ total: 3, solid: 2, incomplete: 1 });
    expect(mapFile.maskedVetoes).toBe(1);
    expect(mapFile.lostVetoReasons).toEqual({ 'in-cloud': 1 });

    const mapAvg = summary.surfaces.map.bySource['inferred:average'];
    expect(mapAvg.restrictive).toEqual({ total: 4, 'no->ok': 2, 'no->care': 1, 'care->ok': 1 });
    expect(mapAvg.unknown).toBe(1);
    expect(mapAvg.missing).toBe(0);

    const listFile = summary.surfaces.list.bySource['inferred:file'];
    expect(listFile.optimistic['ok->no']).toEqual({ total: 1, solid: 0, incomplete: 1 });
    expect(summary.surfaces.list.bySource['inferred:page'].agree).toBe(1);

    // Formatting includes separated surfaces, inferred source labels, masked veto reasons, UTC timestamp, model/build, and cap indicator
    const lines = formatPlaceSummary(summary);
    const joined = lines.join('\n');
    expect(joined).toContain('map [inferred:file]');
    expect(joined).toContain('map [inferred:average]');
    expect(joined).toContain('list [inferred:file]');
    expect(joined).toContain('list [inferred:page]');
    expect(joined).toContain('masked-vetoes 1 (in-cloud:1)');
    expect(joined).toContain('examples (10 of 13, safety-ordered):');
    expect(joined).toContain('[ok->no solid] map 2026-12-31T15:00Z Late Solid Green (inferred:file, page:icon-d2@20261231-06z)');
    expect(joined).toContain('[masked-veto]');
    expect(joined).toContain('[lost: in-cloud]');
    expect(joined).toContain('model:unavailable');
    expect(joined).toContain('wind?');
  });

  it('fails on exact-source differences, missing forecasts, unknown list calls, and places without launches', () => {
    const launch = spot('Elfer');
    const pageOk = makeHour({ source: 'page', speed: 10 });
    const pageWindDiff = makeHour({ source: 'page', speed: 14 }); // still ok, different wind
    const pageSoftDiff = makeHour({ source: 'page', speed: 10, extra: { rough: 'outlook' } }); // still ok, different completeness
    const fileUnknown = makeHour({ source: 'file', noLevels: true, extra: { u: null, v: null, gust: null } });

    const summary = summarizePlace({
      place: 'Stubai',
      listed: 1,
      checked: 1,
      observations: [
        // 1. Exact-source wind mismatch
        { surface: 'map', spot: launch, ms: NOON, shown: pageWindDiff, detailed: pageOk },
        // 2. Exact-source completeness mismatch
        { surface: 'list', spot: launch, ms: NOON, shown: pageSoftDiff, detailed: pageOk },
        // 3. Missing shown forecast
        { surface: 'map', spot: launch, ms: NOON, shown: null, detailed: pageOk },
        // 4. Missing detailed forecast
        { surface: 'list', spot: launch, ms: NOON, shown: makeHour({ source: 'file' }), detailed: null },
        // 5. Unknown in list when page verdict is known
        { surface: 'list', spot: launch, ms: NOON, shown: fileUnknown, detailed: pageOk }
      ]
    });

    assertSummaryReconciles(summary);
    expect(summary.faults).toBe(5);
    expect(summary.surfaces.map.bySource.missing.missing).toBe(1);
    expect(summary.surfaces.list.bySource['inferred:file'].missing).toBe(1);
    expect(summary.surfaces.list.bySource['inferred:file'].unknown).toBe(1);
    expect(summary.examples.every(ex => ex.fault)).toBe(true);

    const empty = summarizePlace({ place: 'Nowhere', listed: 0, checked: 0, observations: [] });
    expect(empty.noLaunches).toBe(true);
    expect(empty.faults).toBe(1);
    expect(formatPlaceSummary(empty).join('\n')).toContain('[FAULT] no launches');
  });

  it('keeps CI-failing faults visible even when preceded by >10 non-fault solid ok->no examples', () => {
    const observations: Observation[] = [];
    for (let i = 1; i <= 12; i++) {
      observations.push({
        surface: 'map',
        spot: spot(`Approx Solid Green ${i}`),
        ms: NOON,
        shown: makeHour({ source: 'file', speed: 10 }),
        detailed: makeHour({ source: 'page', speed: 10, wet: [[1700, 1900]] })
      });
    }
    observations.push({
      surface: 'map',
      spot: spot('Late Missing Fault'),
      ms: NOON + HOUR_MS,
      shown: null,
      detailed: makeHour({ source: 'page', speed: 10 })
    });

    const summary = summarizePlace({
      place: 'Annecy, wide',
      listed: 13,
      checked: 13,
      observations,
      exampleLimit: 10
    });

    assertSummaryReconciles(summary);
    expect(summary.faults).toBe(1);
    expect(summary.totalExamples).toBe(13);
    expect(summary.examples).toHaveLength(10);
    expect(summary.examples[0]!.spot).toBe('Late Missing Fault');
    expect(summary.examples[0]!.fault).toBe(true);
    expect(summary.examples[1]!.direction).toBe('ok->no');
    expect(summary.examples[1]!.completeness).toBe('solid');
  });
});
