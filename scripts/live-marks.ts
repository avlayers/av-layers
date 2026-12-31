/**
 * `pnpm live:marks [--url <site>] [--place <name>]…`: compares map and list launch calls against their detailed pages
 * using the API in `AV_API_BASE`. Compares structured calls (verdict, primary reason, completeness, wind, and veto
 * checks) before formatting, reports map and list separately by source with directional counts and masked vetoes, and
 * orders examples by safety relevance before capping output. Fails on missing launches or forecasts, unknown list
 * calls when the page verdict is known, and exact-source (`inferred:page`) differences.
 */
import { appendFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';
import { valueOf, type Reading, type Run } from '@av/feed';
import { createLiveFeed } from '@av/feed/live';
import {
  call,
  DEFAULT_LIMITS,
  facts,
  isOnlyNamed,
  RANK,
  WORLD,
  xy,
  type Box,
  type CheckId,
  type Reason,
  type Spot,
  type Verdict
} from '@av/pilot';
import type { Hour } from '@av/air';
import { by, KMH } from '@av/air/math';
import { openSite, sunTime } from './built-site.js';

interface Place {
  readonly lat: number;
  readonly lon: number;
  /** Zoom of the map. */
  readonly z: number;
}
const PLACES: Readonly<Record<string, Place>> = {
  'Stubai, close': { lat: 47.12, lon: 11.33, z: 10.6 },
  Stubai: { lat: 47.12, lon: 11.33, z: 9.6 },
  Annecy: { lat: 45.8, lon: 6.25, z: 9.6 },
  'Annecy, wide': { lat: 45.8, lon: 6.25, z: 8.4 },
  'Alps, wide': { lat: 46.8, lon: 10.5, z: 7 },
  Utah: { lat: 40.48, lon: -111.9, z: 9.6 },
  'Fraser Valley': { lat: 49.2, lon: -122.0, z: 9.6 },
  Valle: { lat: 19.1, lon: -100.1, z: 9.6 }
};
/** Half of a phone, and the distance of two samples of the map on it, px. */
const HALF = { across: 195, down: 422 };
const SAMPLES = 12;
/** Hours of tomorrow, in the time of the sun. */
const HOURS = [9, 12, 15];
/** Greatest number of launches at a place, and of example lines about it. */
const MOST = 24;
const LINES = 10;
const TIMEOUT_MS = 60_000;
const BEST = { model: null };

export type Surface = 'map' | 'list';
export type SourceBucket = 'inferred:page' | 'inferred:file' | 'inferred:average' | 'missing';
export type OptimisticDirection = 'ok->no' | 'care->no' | 'ok->care';
export type RestrictiveDirection = 'no->ok' | 'no->care' | 'care->ok';
export type Direction = OptimisticDirection | RestrictiveDirection;
export type Completeness = 'solid' | 'incomplete';

export interface RunContext {
  readonly model: string;
  readonly buildId?: string;
}

interface VetoCheck {
  readonly id: CheckId;
  readonly reason: Reason | null;
}

export interface StructuredCall {
  readonly verdict: Verdict;
  readonly reason: Reason | null;
  readonly soft: boolean;
  readonly windKmh: number | null;
  readonly vetoes: readonly VetoCheck[];
}

export interface Observation {
  readonly surface: Surface;
  readonly spot: Spot;
  readonly ms: number;
  readonly shown: Hour | null | undefined;
  readonly detailed: Hour | null | undefined;
  readonly shownRun?: RunContext | null;
  readonly detailedRun?: RunContext | null;
}

export interface OptimisticCount {
  total: number;
  solid: number;
  incomplete: number;
}

export interface BucketCounts {
  total: number;
  comparable: number;
  agree: number;
  missing: number;
  unknown: number;
  faults: number;
  optimistic: {
    total: number;
    solid: number;
    incomplete: number;
    'ok->no': OptimisticCount;
    'care->no': OptimisticCount;
    'ok->care': OptimisticCount;
  };
  restrictive: {
    total: number;
    'no->ok': number;
    'no->care': number;
    'care->ok': number;
  };
  maskedVetoes: number;
  lostVetoReasons: Record<string, number>;
}

export interface SurfaceSummary {
  readonly totals: BucketCounts;
  readonly bySource: Readonly<Record<SourceBucket, BucketCounts>>;
}

export interface ComparisonExample {
  readonly surface: Surface;
  readonly source: SourceBucket;
  readonly spot: string;
  readonly ms: number;
  readonly kind: 'missing' | 'unknown' | 'agree' | 'optimistic' | 'restrictive';
  readonly direction?: Direction;
  readonly completeness?: Completeness;
  readonly fault: boolean;
  readonly shown: StructuredCall | null;
  readonly detailed: StructuredCall | null;
  readonly lostVetoes: readonly string[];
  readonly shownRun: RunContext | null;
  readonly detailedRun: RunContext | null;
}

export interface PlaceInput {
  readonly place: string;
  readonly listed: number;
  readonly checked: number;
  readonly observations: readonly Observation[];
  readonly timings?: readonly string[];
  readonly requests?: number;
  readonly exampleLimit?: number;
}

export interface PlaceSummary {
  readonly place: string;
  readonly listed: number;
  readonly checked: number;
  readonly noLaunches: boolean;
  readonly surfaces: Readonly<Record<Surface, SurfaceSummary>>;
  readonly faults: number;
  readonly totalExamples: number;
  readonly examples: readonly ComparisonExample[];
  readonly timings: readonly string[];
  readonly requests: number;
}

const SOURCES: readonly SourceBucket[] = ['inferred:page', 'inferred:file', 'inferred:average', 'missing'];
const SURFACES: readonly Surface[] = ['map', 'list'];
const OPTIMISTIC_DIRS: readonly OptimisticDirection[] = ['ok->no', 'care->no', 'ok->care'];
const RESTRICTIVE_DIRS: readonly RestrictiveDirection[] = ['no->ok', 'no->care', 'care->ok'];

const emptyOptimistic = (): OptimisticCount => ({ total: 0, solid: 0, incomplete: 0 });
const emptyCounts = (): BucketCounts => ({
  total: 0,
  comparable: 0,
  agree: 0,
  missing: 0,
  unknown: 0,
  faults: 0,
  optimistic: {
    total: 0,
    solid: 0,
    incomplete: 0,
    'ok->no': emptyOptimistic(),
    'care->no': emptyOptimistic(),
    'ok->care': emptyOptimistic()
  },
  restrictive: { total: 0, 'no->ok': 0, 'no->care': 0, 'care->ok': 0 },
  maskedVetoes: 0,
  lostVetoReasons: {}
});

function inferSource(hour: Hour | null | undefined): SourceBucket {
  if (!hour) return 'missing';
  /* Only a page has the temperature, and only map tiles have total cover without it. */
  if (hour.temp !== null) return 'inferred:page';
  return hour.cover.all === null ? 'inferred:file' : 'inferred:average';
}

function assessHour(hour: Hour | null | undefined, spot: Spot): StructuredCall | null {
  if (!hour) return null;
  const values = facts(hour, spot);
  const assessed = call(values, spot, DEFAULT_LIMITS, { airspace: null });
  const speed = values.wind?.speed;
  const windKmh = speed !== undefined && Number.isFinite(speed) ? Number((speed * KMH).toFixed(1)) : null;
  const vetoes = assessed.checks.filter(check => check.verdict === 'no').map(({ id, reason }) => ({ id, reason }));
  return { verdict: assessed.verdict, reason: assessed.reason, soft: assessed.soft, windKmh, vetoes };
}

const exactEqual = (a: StructuredCall, b: StructuredCall): boolean =>
  a.verdict === b.verdict && a.reason === b.reason && a.soft === b.soft && a.windKmh === b.windKmh;

function recordCounts(bucket: BucketCounts, example: ComparisonExample): void {
  bucket.total++;
  if (example.fault) bucket.faults++;
  if (example.kind === 'missing') {
    bucket.missing++;
    return;
  }
  if (example.kind === 'unknown') {
    bucket.unknown++;
    return;
  }
  bucket.comparable++;
  if (example.kind === 'agree') {
    bucket.agree++;
    if (example.lostVetoes.length > 0) {
      bucket.maskedVetoes++;
      for (const reason of example.lostVetoes)
        bucket.lostVetoReasons[reason] = (bucket.lostVetoReasons[reason] ?? 0) + 1;
    }
    return;
  }
  if (example.kind === 'optimistic' && example.direction && example.completeness) {
    const dir = example.direction as OptimisticDirection;
    bucket.optimistic.total++;
    bucket.optimistic[example.completeness]++;
    bucket.optimistic[dir].total++;
    bucket.optimistic[dir][example.completeness]++;
    return;
  }
  if (example.kind === 'restrictive' && example.direction) {
    const dir = example.direction as RestrictiveDirection;
    bucket.restrictive.total++;
    bucket.restrictive[dir]++;
  }
}

function examplePriority(ex: ComparisonExample): number {
  if (ex.kind === 'optimistic') {
    if (ex.direction === 'ok->no') return ex.completeness === 'solid' ? 0 : 1;
    if (ex.direction === 'care->no') return ex.completeness === 'solid' ? 2 : 3;
    return ex.completeness === 'solid' ? 5 : 6;
  }
  if (ex.fault) return 4;
  if (ex.kind === 'agree' && ex.lostVetoes.length > 0) return 7;
  if (ex.kind === 'unknown') return 8;
  return 9;
}

function compareExamples(a: ComparisonExample, b: ComparisonExample): number {
  return (
    examplePriority(a) - examplePriority(b) ||
    Number(b.fault) - Number(a.fault) ||
    a.ms - b.ms ||
    a.surface.localeCompare(b.surface) ||
    a.spot.localeCompare(b.spot)
  );
}

function evaluateObservation(obs: Observation): { readonly record: ComparisonExample; readonly notable: boolean } {
  const source = inferSource(obs.shown);
  const shown = assessHour(obs.shown, obs.spot);
  const detailed = assessHour(obs.detailed, obs.spot);
  const base = {
    surface: obs.surface,
    source,
    spot: obs.spot.name,
    ms: obs.ms,
    shown,
    detailed,
    shownRun: obs.shownRun ?? null,
    detailedRun: obs.detailedRun ?? null
  };

  if (!shown || !detailed) {
    return { record: { ...base, kind: 'missing', fault: true, lostVetoes: [] }, notable: true };
  }

  if (shown.verdict === 'unknown' || detailed.verdict === 'unknown') {
    const listUnknown = obs.surface === 'list' && shown.verdict === 'unknown' && detailed.verdict !== 'unknown';
    const exactDiff = source === 'inferred:page' && !exactEqual(shown, detailed);
    const fault = listUnknown || exactDiff;
    const notable = fault || shown.verdict !== detailed.verdict;
    return { record: { ...base, kind: 'unknown', fault, lostVetoes: [] }, notable };
  }

  const shownVetoIds = new Set(shown.vetoes.map(v => v.id));
  const lostVetoes = detailed.vetoes.filter(v => !shownVetoIds.has(v.id)).map(v => v.reason ?? v.id);

  if (shown.verdict === detailed.verdict) {
    const masked = shown.verdict === 'no' && lostVetoes.length > 0;
    const exactDiff = source === 'inferred:page' && !exactEqual(shown, detailed);
    return {
      record: { ...base, kind: 'agree', fault: exactDiff, lostVetoes: masked ? lostVetoes : [] },
      notable: masked || exactDiff
    };
  }

  const direction = `${shown.verdict}->${detailed.verdict}` as Direction;
  const fault = source === 'inferred:page';
  if (RANK[shown.verdict] < RANK[detailed.verdict]) {
    const completeness: Completeness = shown.soft ? 'incomplete' : 'solid';
    return {
      record: { ...base, kind: 'optimistic', direction, completeness, fault, lostVetoes },
      notable: true
    };
  }
  return { record: { ...base, kind: 'restrictive', direction, fault, lostVetoes: [] }, notable: true };
}

/** Summarizes all map and list comparisons for a place before truncating examples. */
export function summarizePlace(input: PlaceInput): PlaceSummary {
  const bySurface = (): SurfaceSummary => ({
    totals: emptyCounts(),
    bySource: {
      'inferred:page': emptyCounts(),
      'inferred:file': emptyCounts(),
      'inferred:average': emptyCounts(),
      missing: emptyCounts()
    }
  });
  const surfaces: Record<Surface, SurfaceSummary> = { map: bySurface(), list: bySurface() };
  const notable: ComparisonExample[] = [];
  const noLaunches = input.checked === 0;
  let faults = noLaunches ? 1 : 0;

  for (const obs of input.observations) {
    const { record, notable: keep } = evaluateObservation(obs);
    const surface = surfaces[obs.surface];
    recordCounts(surface.totals, record);
    recordCounts(surface.bySource[record.source], record);
    if (record.fault) faults++;
    if (keep) notable.push(record);
  }

  notable.sort(compareExamples);
  const limit = input.exampleLimit ?? LINES;
  return {
    place: input.place,
    listed: input.listed,
    checked: input.checked,
    noLaunches,
    surfaces,
    faults,
    totalExamples: notable.length,
    examples: notable.slice(0, limit),
    timings: input.timings ?? [],
    requests: input.requests ?? 0
  };
}

function formatRun({ shownRun, detailedRun }: Pick<ComparisonExample, 'shownRun' | 'detailedRun'>): string {
  const tag = (run: RunContext): string => (run.buildId ? `${run.model}@${run.buildId}` : run.model);
  if (shownRun && detailedRun) {
    const a = tag(shownRun);
    const b = tag(detailedRun);
    return a === b ? a : `${a}->${b}`;
  }
  if (detailedRun) return `page:${tag(detailedRun)}`;
  if (shownRun) return `shown:${tag(shownRun)}`;
  return 'model:unavailable';
}

function formatCall(one: StructuredCall | null): string {
  if (!one) return 'no data';
  const completeness = one.soft ? 'incomplete' : 'solid';
  const wind = one.windKmh === null ? 'wind?' : `${one.windKmh.toFixed(1)} km/h`;
  const parts = [one.verdict, ...(one.reason ? [one.reason] : [])];
  return `${parts.join(' ')} (${completeness}, ${wind})`;
}

function formatExampleTag(ex: ComparisonExample): string {
  const prefix = ex.fault ? 'FAULT ' : '';
  if (ex.kind === 'optimistic') return `[${prefix}${ex.direction} ${ex.completeness}]`;
  if (ex.kind === 'restrictive') return `[${prefix}${ex.direction}]`;
  if (ex.kind === 'agree' && ex.lostVetoes.length > 0) return `[${prefix}masked-veto]`;
  if (ex.kind === 'agree') return `[${prefix}exact-detail]`;
  return `[${prefix}${ex.kind}]`;
}

function formatBucket(label: string, bucket: BucketCounts, surfaceTotal: number): string {
  const optParts = OPTIMISTIC_DIRS.map(dir => {
    const c = bucket.optimistic[dir];
    return `${dir} ${c.total} [${c.solid} solid, ${c.incomplete} incomplete]`;
  });
  const optText =
    bucket.optimistic.total > 0
      ? `optimistic ${bucket.optimistic.total} (${bucket.optimistic.solid} solid, ${bucket.optimistic.incomplete} incomplete: ${optParts.join(', ')})`
      : 'optimistic 0';
  const resParts = RESTRICTIVE_DIRS.map(dir => `${dir} ${bucket.restrictive[dir]}`);
  const resText =
    bucket.restrictive.total > 0 ? `restrictive ${bucket.restrictive.total} (${resParts.join(', ')})` : 'restrictive 0';
  const lostEntries = Object.entries(bucket.lostVetoReasons).toSorted((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  const maskedText =
    bucket.maskedVetoes > 0
      ? `masked-vetoes ${bucket.maskedVetoes} (${lostEntries.map(([r, n]) => `${r}:${n}`).join(', ')})`
      : 'masked-vetoes 0';
  return (
    `  ${label} ${bucket.total}/${surfaceTotal} ` +
    `(comparable ${bucket.comparable}, agree ${bucket.agree}, missing ${bucket.missing}, unknown ${bucket.unknown}` +
    `${bucket.faults > 0 ? `, faults ${bucket.faults}` : ''}): ${optText}; ${resText}; ${maskedText}`
  );
}

/** Formats a place summary with complete per-surface, per-source counts followed by safety-ordered examples. */
export function formatPlaceSummary(summary: PlaceSummary): readonly string[] {
  const timingText = summary.timings.length > 0 ? ` (${summary.timings.join('; ')})` : '';
  const out: string[] = [
    `${summary.place}: ${summary.listed} launches (${summary.checked} checked); faults: ${summary.faults}; requests: ${summary.requests}${timingText}`
  ];
  if (summary.noLaunches) out.push('  [FAULT] no launches');

  for (const name of SURFACES) {
    const surface = summary.surfaces[name];
    const active = SOURCES.filter(source => surface.bySource[source].total > 0);
    if (active.length === 0) continue;
    if (active.length > 1) out.push(formatBucket(`${name} [all]`, surface.totals, surface.totals.total));
    for (const source of active) out.push(formatBucket(`${name} [${source}]`, surface.bySource[source], surface.totals.total));
  }

  if (summary.totalExamples > 0) {
    out.push(`  examples (${summary.examples.length} of ${summary.totalExamples}, safety-ordered):`);
    for (const ex of summary.examples) {
      const utc = `${new Date(ex.ms).toISOString().slice(0, 16)}Z`;
      const lost = ex.lostVetoes.length > 0 ? ` [lost: ${ex.lostVetoes.join(', ')}]` : '';
      out.push(
        `    ${formatExampleTag(ex)} ${ex.surface} ${utc} ${ex.spot} (${ex.source}, ${formatRun(ex)}): ` +
          `${formatCall(ex.shown)} -> ${formatCall(ex.detailed)}${lost}`
      );
    }
  }
  return out;
}

const runContextOf = (run: Run | null | undefined): RunContext | null =>
  run ? { model: run.model, ...(run.buildId ? { buildId: run.buildId } : {}) } : null;

/** Reads until the answer is complete. */
async function complete<T>(read: () => Reading<T>): Promise<T | null> {
  const end = Date.now() + TIMEOUT_MS;
  for (;;) {
    const answer = read();
    const isLoading = answer.state === 'loading' || (answer.state === 'ready' && answer.rest?.state === 'loading');
    if (!isLoading || Date.now() > end) return valueOf(answer);
    await new Promise(done => setTimeout(done, 20));
  }
}
const perPixel = ({ z }: Place): number => WORLD / (512 * 2 ** z);
function boxOf(place: Place): Box {
  const [x, y] = xy(place.lat, place.lon);
  const [across, down] = [HALF.across * perPixel(place), HALF.down * perPixel(place)];
  return [x - across, y - down, x + across, y + down];
}
const middleOf = (values: readonly number[]): number => values.toSorted(by(value => value))[values.length >> 1] ?? 0;

async function main(): Promise<void> {
  const { values: options } = parseArgs({
    options: { url: { type: 'string' }, place: { type: 'string', multiple: true, default: Object.keys(PLACES) } }
  });
  const site = await openSite(options.url);
  /** Duration of the requests for the current hour, ms. */
  let took: number[] = [];
  const feed = createLiveFeed({
    api: process.env['AV_API_BASE'] ?? '',
    files: site.url,
    /* Node has no reader for WebP: marks and pages both go without the ground */
    readHeights: () => Promise.resolve(null),
    async fetch(...how) {
      const start = performance.now();
      try {
        return await fetch(...how);
      } finally {
        took.push(performance.now() - start);
      }
    }
  });
  const lines: string[] = [];
  const say = (line: string): void => {
    lines.push(line);
    console.log(line);
  };
  let totalFaults = 0;
  let totalRequests = 0;

  async function compare(name: string): Promise<void> {
    const place = PLACES[name];
    if (!place) throw new Error(`Unknown place: ${name}`);
    const view = boxOf(place);
    const [x, y] = xy(place.lat, place.lon);
    took = [];
    const listed = ((await complete(() => feed.launches(view))) ?? []).filter(spot => !isOnlyNamed(spot));
    let placeRequests = took.length;
    const spots = listed.toSorted(by(({ at }) => Math.hypot(at[0] - x, at[1] - y))).slice(0, MOST);
    const timings: string[] = [];
    const observations: Observation[] = [];

    for (const ms of HOURS.map(hour => sunTime(place.lon, 1, hour))) {
      const start = performance.now();
      took = [];
      const hours = await complete(() => feed.launchHours(view, ms, BEST, SAMPLES * perPixel(place)));
      timings.push(`${Math.round(performance.now() - start)} ms, ${took.length} req of ${Math.round(middleOf(took))} ms`);
      placeRequests += took.length;
      took = [];
      for (const spot of spots) {
        const pageWeek = await complete(() => feed.week(spot, BEST, ms));
        const listWeek = await complete(() => feed.launchWeek(spot, spots, BEST, ms));
        const detailed = pageWeek?.at(ms);
        const detailedRun = runContextOf(pageWeek?.run(ms));
        observations.push({ surface: 'map', spot, ms, shown: hours?.get(spot.id), detailed, detailedRun });
        observations.push({
          surface: 'list',
          spot,
          ms,
          shown: listWeek?.at(ms),
          detailed,
          shownRun: runContextOf(listWeek?.run(ms)),
          detailedRun
        });
      }
      placeRequests += took.length;
    }

    const summary = summarizePlace({
      place: name,
      listed: listed.length,
      checked: spots.length,
      observations,
      timings,
      requests: placeRequests
    });
    for (const line of formatPlaceSummary(summary)) say(line);
    totalFaults += summary.faults;
    totalRequests += summary.requests;
  }

  for (const name of options.place) await compare(name);
  say(`Total: ${options.place.length} places; faults: ${totalFaults}; requests: ${totalRequests}`);
  if (process.env.GITHUB_STEP_SUMMARY)
    appendFileSync(process.env.GITHUB_STEP_SUMMARY, ['', '```', ...lines, '```', ''].join('\n'));
  await site.close();
  /* the feed keeps timers */
  process.exit(totalFaults ? 1 : 0);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  await main();
}
