/** Optional fixed-hour Wave section and versioned horizontal airspace crossings. */
import { DAY_MS } from '@av/contracts/time';
import { readBoundedBody, type PinnedBuild } from '@av/client';
import { crossingLimits, decodeAirspaceParts, routeCrossings, TILES } from '@av/client/route/airspace';
import { AIRSPACE_MAX_STALE_DAYS, AIRSPACE_PRODUCTION_TAG_RE, isSurface, tileKey, TILE_ZOOM, type AreaProps } from '@av/contracts/airspace';
import { cumulativeM, type Turnpoint } from '@av/client/route/model';
import { altitudeRange, detectLeeRotorBands, extractCloudCells, isRouteWaveCapable, W_MASK_MPS } from '@av/client/route/wave';
import { fetchTransect } from '@av/client/transect';
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import { distanceM } from '@av/contracts/geometry';
import type { TransectResponse } from '@av/contracts/transect';
import pLimit from 'p-limit';
import type { Options } from './runs.ts';
import { UpstreamLimitError, type LaunchClient } from './upstream.ts';

const unavailable = (reason: string) => ({ available: false as const, reason });

interface Motion { at_m: number; altitude_msl_m: number; vertical_mps: number }

function waveSection(data: TransectResponse) {
  const basis = { valid_utc: data.frame.validTime, grid_km: data.gridKm };
  if (!isRouteWaveCapable(data)) return { ...basis, ...unavailable(data.waveCapable ? 'column_spacing' : 'coarse_grid') };
  const { minZ, maxZ } = altitudeRange(data);
  const incomplete_m: number[] = [];
  let up: Motion | null = null, down: Motion | null = null, measured = 0;
  for (const col of data.columns) {
    const at_m = Math.round(col.distanceM);
    if (col.status !== 'valid') { incomplete_m.push(at_m); continue; }
    let missing = col.terrainM === null, count = 0;
    for (const [k, z] of col.z.entries()) {
      if (z === null) { missing = true; continue; }
      if (z < Math.max(minZ, col.terrainM ?? minZ) || z > maxZ) continue;
      const w = col.w[k];
      if (col.uAlong[k] === null || col.rh[k] === null) missing = true;
      if (w === null) { missing = true; continue; }
      count++;
      if (Math.abs(w) < W_MASK_MPS) continue;
      const motion = { at_m, altitude_msl_m: Math.round(z), vertical_mps: w };
      if (w > (up?.vertical_mps ?? 0)) up = motion;
      if (w < (down?.vertical_mps ?? 0)) down = motion;
    }
    measured += count;
    if (missing || !count) incomplete_m.push(at_m);
  }
  const rotor_bands = detectLeeRotorBands(data).map(band => ({
    from_m: Math.floor(band.x0), to_m: Math.ceil(band.x1), low_msl_m: Math.floor(band.z0), high_msl_m: Math.ceil(band.z1)
  }));
  if (!measured && !rotor_bands.length) return { ...basis, ...unavailable('no_profile_values') };
  const cloud = extractCloudCells(data).filter(cell => cell.z0 < maxZ && cell.z1 > minZ && cell.z1 > cell.z0);
  return {
    ...basis, available: true as const, partial: !!incomplete_m.length, incomplete_m,
    columns: data.columns.length, max_msl_m: maxZ, motion_threshold_mps: W_MASK_MPS,
    strongest_up: up, strongest_down: down, rotor_bands,
    lowest_cloud_cell_msl_m: cloud.length ? Math.floor(Math.max(minZ, Math.min(...cloud.map(cell => cell.z0)))) : null
  };
}

export async function readWave(api: LaunchClient, build: PinnedBuild, points: readonly Turnpoint[], frame: string, options: Options) {
  options.signal.throwIfAborted();
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(DEFAULT_REQUEST_TIMEOUT_MS)]);
  if (!api.xcOptions.fetchImpl) return unavailable('not_configured');
  try {
    const data = await fetchTransect({ ...api.xcOptions, now: options.now }, build, { points, frame, signal });
    signal.throwIfAborted();
    // The transect service rounds station coordinates to five decimal places.
    if (distanceM(data.columns[0]!, points[0]!) > 1 || distanceM(data.columns.at(-1)!, points.at(-1)!) > 1
      || data.columns[0]!.distanceM !== 0 || data.columns.at(-1)!.distanceM !== data.lengthM) return unavailable('wrong_section');
    return waveSection(data);
  } catch (error) {
    options.signal.throwIfAborted();
    return unavailable(error instanceof UpstreamLimitError ? 'budget' : signal.aborted ? 'timeout' : 'transect_unavailable');
  }
}

const ATTRIBUTION = 'Adapted from openAIP (https://www.openaip.net, CC BY-NC 4.0 https://creativecommons.org/licenses/by-nc/4.0/)';
const MAX_TILES = 8, MAX_CROSSINGS = 32;

function crossing(props: AreaProps, fromM: number, toM: number) {
  // The tile provides no ground envelope. Keep published AGL and withhold the affected MSL edge.
  const { floor, floorM, ceilingM, missing } = crossingLimits(props, null, null);
  return {
    from_m: Math.floor(fromM), to_m: Math.ceil(toM), name: props.n.slice(0, 100), kind: props.k, class: props.c || null,
    ...(props.e ? { equipment: props.e === 5 ? 'TMZ' : 'RMZ' } : {}),
    floor: isSurface(floor) ? 'SFC' : props.f, ceiling: props.t, terrain_missing: missing,
    floor_low_msl_m: floorM === null ? null : Math.floor(floorM),
    ceiling_high_msl_m: ceilingM === null ? null : Math.ceil(ceilingM)
  };
}

export async function readAirspace(points: readonly Turnpoint[], options: Options, source?: { baseUrl: string; fetchImpl: typeof fetch }) {
  options.signal.throwIfAborted();
  if (!source) return unavailable('not_configured');
  const release = source.baseUrl.split('/').at(-1)!, date = AIRSPACE_PRODUCTION_TAG_RE.exec(release)?.[1];
  const published = Date.parse(`${date}T00:00:00Z`), age = Math.floor((options.now() - published) / DAY_MS);
  if (!date || !Number.isFinite(published) || new Date(published).toISOString().slice(0, 10) !== date || age < 0
    || source.baseUrl !== `${options.appOrigin}/airspace/${release}`) return unavailable('invalid_release');
  if (age > AIRSPACE_MAX_STALE_DAYS) return unavailable('stale_release');
  if (points.some((p, i) => Math.abs(p.lat) > 85 || (i && Math.abs(points[i - 1]!.lon - p.lon) > 180))) return unavailable('outside_coverage');

  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(5000)]);
  const read = async (path: string, bytes: number) => {
    signal.throwIfAborted();
    const response = await source.fetchImpl(`${source.baseUrl}/${path}`, { signal, redirect: 'manual' });
    if (response.status !== 200 || response.redirected) {
      await response.body?.cancel();
      throw new Error('Airspace unavailable');
    }
    return (await readBoundedBody(response, bytes, signal)).bytes;
  };
  try {
    const keys: unknown = JSON.parse(new TextDecoder().decode(await read('tiles.json', 512 * 1024)));
    if (!Array.isArray(keys) || !keys.length || keys.some(k => !Number.isInteger(k) || k < 0 || k >= TILES * TILES)) return unavailable('invalid_index');
    const present = new Set(keys), limit = pLimit(2), cumulative = cumulativeM(points);
    let remaining = MAX_TILES;
    const { runs, unknown } = await routeCrossings({ points, cumulative }, async (x, y) => {
      if (!present.has(tileKey(x, y))) return [];
      if (remaining-- <= 0) throw new RangeError('Airspace tile limit');
      return limit(async () => decodeAirspaceParts(await read(`${TILE_ZOOM}/${x}/${y}.pbf`, 128 * 1024)));
    });
    signal.throwIfAborted();
    if (unknown.length + runs.reduce((n, run) => n + run.spans.length, 0) > MAX_CROSSINGS) return unavailable('too_many_crossings');
    const crossings = runs.flatMap(({ props, spans }) => spans.map(([a, b]) => crossing(props, a, b))).sort((a, b) => a.from_m - b.from_m);
    const terrainMissing = crossings.some(c => c.terrain_missing);
    const allMissing = unknown.length === 1 && unknown[0]![0] === 0 && unknown[0]![1] >= cumulative.at(-1)!;
    return {
      ...allMissing ? unavailable('tiles_unavailable') : { available: true as const },
      release, attribution: ATTRIBUTION, scope: 'horizontal_crossings',
      partial: !!unknown.length || terrainMissing, crossings,
      unknown_m: unknown.map(([a, b]) => [Math.floor(a), Math.ceil(b)]),
      not_assessed: ['activation', 'clearance', 'NOTAMs', ...unknown.length ? ['airspace_gaps'] : [], ...terrainMissing ? ['AGL_to_MSL'] : []]
    };
  } catch (error) {
    options.signal.throwIfAborted();
    return unavailable(error instanceof UpstreamLimitError ? 'budget' : signal.aborted ? 'timeout' : 'airspace_unavailable');
  }
}
