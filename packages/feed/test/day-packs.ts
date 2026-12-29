/** Encoded day-pack fixtures for testing live route-pack day validation and client/feed agreement. */
import { ApiClient, routePackReads, routePackValues, routeSampleValues, type PinnedBuild } from '@av/client';
import type { Grid } from '@av/contracts/geometry';
import { LAYERS, STATUS_VALID } from '@av/contracts/layers';
import {
  decodeRoutePack,
  encodeRoutePack,
  routePackCells,
  routePackLayout,
  routePackNativeCells
} from '@av/contracts/route-pack';
import { xy, type LatLon } from '@av/pilot';
import { STAR_CHECK_HAZARD_INPUT_MISSING, starReasonCode } from '@av/soaring';
import { createPacks } from '../src/live/along/packs.ts';
import { RequestCache } from '../src/live/requests.ts';
import { buildOf, CYCLE, firstHours, HOUR } from './served.ts';
import { until } from './until.ts';
import { GFS_WRAP_GRID } from './wrap.ts';

const GFS_FINE_GRID: Grid = {
  ...{ kind: 'regular-latlon', lon0: -180, lat0: 90, dx: 0.125, dy: -0.125, width: 2880, height: 1441 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: true }
};
const REGIONAL_NATIVE: Grid = {
  ...{ kind: 'regular-latlon', lon0: 10, lat0: 48, dx: 0.5, dy: -0.5, width: 21, height: 11 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const REGIONAL_FINE: Grid = {
  ...{ kind: 'regular-latlon', lon0: 10, lat0: 48, dx: 0.25, dy: -0.25, width: 41, height: 21 },
  ...{ earthRadiusM: 6_371_229, wrapLongitude: false }
};
const STAR_V19 = { ...LAYERS, 'star-rating': { ...LAYERS['star-rating'], methodId: 'native-star-rating-v19' } };

const CLEAR_REASON = starReasonCode({ status: 'valid', stars: 4, factor: 'climb', flags: 0, checks: 0 })!;
const MISSING_FLAG_REASON = starReasonCode({
  status: 'valid',
  stars: 3,
  factor: 'climb',
  flags: 0,
  checks: STAR_CHECK_HAZARD_INPUT_MISSING
})!;

/** GFS fine-grid build with 72 hourly frames (`f001`..`f072`), where days 1 and 2 both hold 24 frames. */
function gfsSwapBuild(): PinnedBuild {
  const base = buildOf({ model: 'gfs', id: 'gfs-swap', cycle: CYCLE, hours: firstHours(72), grid: GFS_WRAP_GRID });
  return {
    ...base,
    manifest: {
      ...base.manifest,
      frames: base.manifest.frames.map((frame, i) => ({ ...frame, id: `f${String(i + 1).padStart(3, '0')}` })),
      surfaces: [...base.manifest.surfaces, { kind: 'fine', grid: GFS_FINE_GRID, layers: base.manifest.layers }],
      descriptors: { ...base.manifest.descriptors, layers: STAR_V19 }
    }
  } as unknown as PinnedBuild;
}

/** Encoded format-2 pack for a block and frame list with per-frame `precip-rate` overrides. */
function encodeRainPack(
  build: PinnedBuild,
  block: readonly [number, number],
  frames: readonly string[],
  rainByFrame: Readonly<Record<string, number>>
): Uint8Array<ArrayBuffer> {
  const [columns, rows] = routePackCells(routePackLayout(build.manifest)!.grid, block);
  const cells = columns * rows;
  const count = frames.length * cells;
  const values = new Int16Array(count * 2);
  values.fill(2000, 0, count);
  frames.forEach((id, f) => {
    values.fill(Math.round((rainByFrame[id] ?? 0) * 10), count + f * cells, count + (f + 1) * cells);
  });
  return encodeRoutePack({
    ...{ version: 2, buildId: build.manifest.buildId, block, columns, rows, frames },
    ...{ layers: ['usable-lift-msl', 'precip-rate'], scales: [1, 10], values },
    flags: new Uint8Array(values.length).fill(STATUS_VALID)
  }) as Uint8Array<ArrayBuffer>;
}

/** Non-wrapping regional build centred at 15°E whose frames cross local midnight before rolling over at 03:00 solar. */
function regionalRolloverBuild(kind: 'native' | 'fine'): PinnedBuild {
  const hours = Array.from({ length: 30 }, (_, i) => i + 22);
  const base = buildOf({ model: 'icon-eu', id: `agree-${kind}`, cycle: CYCLE, hours, grid: REGIONAL_NATIVE });
  const surfaces =
    kind === 'fine'
      ? [...base.manifest.surfaces, { kind: 'fine', grid: REGIONAL_FINE, layers: base.manifest.layers }]
      : base.manifest.surfaces;
  return {
    ...base,
    manifest: { ...base.manifest, surfaces, descriptors: { ...base.manifest.descriptors, layers: STAR_V19 } }
  } as unknown as PinnedBuild;
}

function encodeAgreementPack(
  build: PinnedBuild,
  kind: 'native' | 'fine',
  version: 1 | 2,
  reasonCode: number,
  block: readonly [number, number],
  day: number
): Uint8Array<ArrayBuffer> {
  const plan = routePackLayout(build.manifest)!;
  const frames = plan.days[day]!;
  const [columns, rows] = routePackCells(plan.grid, block);
  const cells = columns * rows;
  const layers = [
    'usable-lift-msl',
    'usable-lift-agl',
    'precip-rate',
    'star-rating',
    'star-rating-reason',
    'storm-level'
  ] as const;
  const values = new Int16Array(layers.length * frames.length * cells);
  const set = (l: number, f: number, val: number) =>
    values.fill(val, (l * frames.length + f) * cells, (l * frames.length + f + 1) * cells);
  for (let f = 0; f < frames.length; f++) {
    set(0, f, 2200 + day * 300 + f * 10);
    set(1, f, 1200);
    set(3, f, 3);
    set(4, f, reasonCode);
  }
  const native =
    version === 2 && kind === 'fine' ? encodeNativeDonors(plan.grid, block, frames.length, reasonCode) : undefined;
  return encodeRoutePack({
    ...{ version, buildId: build.manifest.buildId, block, columns, rows, frames },
    ...{ layers, scales: [1, 1, 10, 1, 1, 1], values },
    flags: new Uint8Array(values.length).fill(STATUS_VALID),
    ...(native ? { native } : {})
  }) as Uint8Array<ArrayBuffer>;
}

function encodeNativeDonors(grid: Grid, block: readonly [number, number], frameCount: number, reasonCode: number) {
  const cells = routePackNativeCells(grid, REGIONAL_NATIVE, block);
  const layers = ['star-rating', 'star-rating-reason', 'storm-level'] as const;
  const values = new Int16Array(layers.length * frameCount * cells.length);
  const set = (l: number, f: number, val: number) =>
    values.fill(val, (l * frameCount + f) * cells.length, (l * frameCount + f + 1) * cells.length);
  for (let f = 0; f < frameCount; f++) {
    set(0, f, 3);
    set(1, f, reasonCode);
  }
  return { cells, layers, scales: [1, 1, 1], values, flags: new Uint8Array(values.length).fill(STATUS_VALID) };
}

/** Real `ApiClient` backed by encoded day packs for comparing client and feed readings. */
function agreementApi(build: PinnedBuild, kind: 'native' | 'fine', version: 1 | 2, reasonCode: number) {
  return new ApiClient({
    baseUrl: 'https://api.test',
    now: () => CYCLE,
    fetchImpl: async input => {
      const url = new URL(String(input));
      const [bx, by] = url.searchParams.get('block')!.split(',').map(Number) as [number, number];
      const day = Number(url.searchParams.get('day'));
      const body = encodeAgreementPack(build, kind, version, reasonCode, [bx, by], day);
      return new Response(body, version === 1 ? { headers: { 'x-av-device': '1' } } : undefined);
    }
  });
}

/** Reads `f25` (post-midnight day 0) and `f26` (03:00 local rollover day 1) through both feed and client. */
export async function compareDayReaders(kind: 'native' | 'fine', version: 1 | 2, reasonCode: number) {
  const build = regionalRolloverBuild(kind);
  const plan = routePackLayout(build.manifest)!;
  const place: LatLon = { lat: 47, lon: 12 };
  const moments = [CYCLE + 25 * HOUR, CYCLE + 26 * HOUR] as const;
  const api = agreementApi(build, kind, version, reasonCode);
  const packs = createPacks(api, new RequestCache());
  const cells = await until(() => {
    const current = packs(build, [xy(place.lat, place.lon), xy(place.lat, place.lon + 0.05)], moments, () => null);
    if (current.lack !== null || !current.at(place, moments[0]) || !current.at(place, moments[1]))
      throw new Error('loading');
    return current;
  });
  const { reads, packs: keys } = routePackReads(build, [
    { ...place, frame: 'f25' },
    { ...place, frame: 'f26' }
  ]);
  const loaded = new Map(
    await Promise.all(keys.map(async k => [k.key, await api.routePack(build, k.block, k.day)] as const))
  );
  const rows = (['f25', 'f26'] as const).map((id, i) => {
    const frame = cells.at(place, moments[i]!)!.now;
    const feed = routeSampleValues(frame, build);
    const client = routePackValues(build, reads[i]!, loaded)!;
    const pick = (v: typeof client) => [v.covered, v.liftMslM, v.hazard, Boolean(v.hazardChecksIncomplete)] as const;
    return {
      id,
      frameId: frame.id,
      feed: pick(feed),
      client: pick(client),
      hazard: client.hazard,
      incomplete: Boolean(client.hazardChecksIncomplete)
    };
  });
  return { build, plan, rows };
}

/** Real `ApiClient` + `createPacks` harness serving day 2's pack for day 1 until `serveDay1()` flips to day 1. */
export function daySwapHarness() {
  const build = gfsSwapBuild();
  const layout = routePackLayout(build.manifest)!;
  const day1 = layout.days[1]!;
  const day2 = layout.days[2]!;
  let swapped = true;
  let fetches = 0;
  const api = new ApiClient({
    baseUrl: 'https://api.test',
    now: () => CYCLE,
    retryDelayMs: 0,
    fetchImpl: async () => {
      fetches++;
      return new Response(
        swapped
          ? encodeRainPack(build, [90, 45], day2, { f027: 0 })
          : encodeRainPack(build, [90, 45], day1, { f003: 10 })
      );
    }
  });
  const requests = new RequestCache();
  const packs = createPacks(api, requests);
  const route = [xy(0, 0), xy(0, 0.05)] as const;
  const f003Ms = CYCLE + 3 * HOUR;
  const read = () => packs(build, route, [f003Ms], () => null);
  const settle = (wantFailed: boolean) =>
    until(() => {
      const current = read();
      if (wantFailed ? current.lack?.state !== 'blank' : current.lack !== null) throw new Error('loading');
      return current;
    });
  return {
    ...{ build, layout, day1, day2, requests, f003Ms, settle },
    fetches: () => fetches,
    serveDay1: () => {
      swapped = false;
      requests.retry();
    }
  };
}

/** Injects a mismatched `RoutePack` directly via a stubbed `api.routePack` to exercise `packs.ts` defense-in-depth. */
export async function readStubbedMismatch(kind: 'wrong-day' | 'wrong-build') {
  const build = gfsSwapBuild();
  const layout = routePackLayout(build.manifest)!;
  const pack = decodeRoutePack(
    encodeRainPack(build, [90, 45], kind === 'wrong-day' ? layout.days[2]! : layout.days[1]!, { f003: 10 })
  );
  const bad = kind === 'wrong-build' ? { ...pack, buildId: 'other-build' } : pack;
  const packs = createPacks({ routePack: async () => bad }, new RequestCache());
  const f003Ms = CYCLE + 3 * HOUR;
  const cells = await until(() => {
    const current = packs(build, [xy(0, 0), xy(0, 0.05)], [f003Ms], () => null);
    if (current.lack !== null) throw new Error('loading');
    return current;
  });
  return cells.at({ lat: 0, lon: 0 }, f003Ms);
}

type AgreementCase = readonly [
  kind: 'native' | 'fine',
  version: 1 | 2,
  label: 'clear' | 'missing-flag',
  reasonCode: number
];
export const AGREEMENT_CASES: readonly AgreementCase[] = (['native', 'fine'] as const).flatMap(kind =>
  ([1, 2] as const).flatMap(version => [
    [kind, version, 'clear', CLEAR_REASON] as const,
    [kind, version, 'missing-flag', MISSING_FLAG_REASON] as const
  ])
);
