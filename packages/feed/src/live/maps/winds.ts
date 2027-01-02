/** Winds over a view: at one height for the map, and at several heights over a place. */
import type { WindSampler } from '@av/client/wind';
import { STATUS_NO_LIFT } from '@av/contracts/layers';
import { topWindRatio, WIND_HEIGHTS, WIND_MSL_HEIGHTS } from '@av/contracts/wind-data';
import { latLon, windFromColumns, type AreaWind, type Box, type LatLon } from '@av/pilot';
import { topOf, type Level } from '@av/air';
import { Cache } from '@av/air/cache';
import { mix } from '@av/air/math';
import type { Choice, Feed, WindField, WindHeight } from '../../feed.ts';
import { blank, isBlank, type Blank, type Reading } from '../../reading.ts';
import { fineGrid, nativeGrid } from '../cells.ts';
import { viewOf } from '../view.ts';
import type { Places } from './fields.ts';
import { mayAverage } from './level.ts';
import { priorityOf } from './loaders.ts';
import type { Hold } from './retained.ts';
import type { MapSource, MapView } from './source.ts';
import { loadLift } from './thermals.ts';

export type Wind = readonly [east: number, north: number];
/** Null below the ground, undefined where the model has no value. */
type MaybeWind = Wind | null | undefined;
type Height = number | 'surface';
/** Greatest number of cached answers. */
const MAX_CACHED = 10;
type Datum = 'agl' | 'msl';

/** The wind at a height, for drawing: places within about 200 m have the same one. */
export function windReader(
  source: WindSampler,
  height: Height,
  datum: Datum = 'agl'
): (lat: number, lon: number) => MaybeWind {
  const field = source.field(height, datum);
  return (lat, lon) => {
    const { status, u, v } = field.sample(lat, lon);
    if (status === STATUS_NO_LIFT) return null;
    return u === null || v === null ? undefined : [u, v];
  };
}
/** The wind exactly at a place. */
function windOver(source: WindSampler, lat: number, lon: number, height: Height | 'lift'): Wind | null {
  const { u, v } = source.sample(lat, lon, height);
  return u === null || v === null ? null : [u, v];
}
/** Interpolates between two winds. */
export const between = (a: Wind, b: Wind, share: number): Wind => [mix(a[0], b[0], share), mix(a[1], b[1], share)];

/* ---- over a place ---- */
/** Heights above the ground of the tiles that make up a column of air, m. */
const COLUMN_HEIGHTS = [20, 100, 250, 500, 1000, 1500, 2000, 3000, 4000] as const;
/** The winds over a place, from the lowest up. */
export interface Winds {
  /** Ground of the tiles, m above the sea. It is finer than the one of the model. */
  readonly ground: number;
  /** At 10 m above the ground of the model. */
  readonly low: Wind;
  /** The model has no winds below its own ground. */
  readonly levels: readonly Level[];
}
export type WindsAt = (lat: number, lon: number) => Winds | null;
/** The winds at `heights` above the ground of the tiles, m. */
export const windsFrom =
  (source: WindSampler, heights: readonly number[]): WindsAt =>
  (lat, lon) => {
    const ground = source.groundAt(lat, lon);
    const low = windOver(source, lat, lon, 'surface');
    if (ground === null || !low) return null;
    const levels = heights.flatMap((height): Level[] => {
      const wind = windOver(source, lat, lon, height);
      return wind ? [{ z: ground + height, temp: null, dew: null, u: wind[0], v: wind[1], up: null }] : [];
    });
    return { ground, low, levels };
  };

/* ---- over an area ---- */
export function windsOver(maps: MapSource, ms: number, box: Box, choice: Choice): Reading<AreaWind> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  return maps.read<AreaWind>({
    kind: 'wind',
    ...seen.value,
    what: 'all',
    async load(signal, hold) {
      const heights = COLUMN_HEIGHTS;
      const source = await maps.surfaceWinds(seen.value, { heights, withGround: true }, signal, hold);
      if (!source) return blank('failed');
      const windsAt = windsFrom(source, heights);
      return windFromColumns(at => {
        const { lat, lon } = latLon(at);
        const winds = windsAt(lat, lon);
        return winds && { ground: winds.ground, u: winds.low[0], v: winds.low[1], levels: winds.levels };
      });
    },
    max: MAX_CACHED,
    repeat: () => windsOver(maps, ms, box, choice)
  });
}

/* ---- on the map ---- */
/** Greatest served height above the ground, m. */
const HIGHEST = WIND_HEIGHTS.at(-1)!;
/** The two served heights around a height, and the position between them, 0 to 1. */
interface Heights {
  readonly low: Height;
  readonly high: number | null;
  readonly share: number;
}
function heightsFor(metres: number, served: readonly number[]): Heights {
  const i = served.findIndex(height => height >= metres);
  const exact = i <= 0 || served[i] === metres;
  if (exact) return { low: served.at(i)!, high: null, share: 0 };
  const [low, high] = [served[i - 1]!, served[i]!];
  return { low, high, share: (metres - low) / (high - low) };
}
/** The wind between two heights. If one of them has no value, the closer one is used alone, as `floorOver` assumes. */
function mixed(below: MaybeWind, above: MaybeWind, share: number): MaybeWind {
  if (below && above) return between(below, above, share);
  return share > 0.5 ? above : below;
}
type Loaded = Omit<WindField, 'from'>;
type Load = (
  maps: MapSource,
  mapView: MapView,
  isAveraged: boolean,
  how: readonly [AbortSignal, Hold]
) => Promise<Loaded | Blank>;
/** Above the sea: the wind has a value above this height. Between served heights it is that of the closer one, which must be above the ground. */
const floorOver =
  (source: WindSampler) =>
  (x: number, y: number): number | null => {
    const { lat, lon } = latLon([x, y]);
    const ground = source.groundAt(lat, lon);
    const i = ground === null ? -1 : WIND_MSL_HEIGHTS.findIndex(height => height > ground);
    if (i < 0) return null;
    return i ? (WIND_MSL_HEIGHTS[i - 1]! + WIND_MSL_HEIGHTS[i]!) / 2 : 0;
  };
const loadAt =
  ({ low, high, share }: Heights, datum: Datum): Load =>
  async (maps, mapView, isAveraged, [signal, hold]) => {
    const source = await maps.winds(
      mapView,
      { height: low, reference: datum, isAveraged, compact: low === 'surface' && high === null },
      signal,
      hold
    );
    if (!source) return blank('failed');
    /* averaged sources know their ground only with the terrain; the wind is drawn without it */
    await Promise.all([
      high !== null && source.loadHeight(high, signal, false, datum),
      datum === 'msl' && source.warmTerrain(signal, priorityOf(hold)).catch(() => {})
    ]);
    const below = windReader(source, low, datum);
    const above = high === null ? null : windReader(source, high, datum);
    const at: WindField['at'] = (x, y) => {
      const { lat, lon } = latLon([x, y]);
      return above ? mixed(below(lat, lon), above(lat, lon), share) : below(lat, lon);
    };
    return datum === 'msl' ? { at, floor: floorOver(source) } : { at, compact: source.compact };
  };
/**
 * At the top of the lift, for which the server has the wind. If the lift ends lower, at a cloud base, it is between two heights. Without lift it
 * is at the surface.
 */
const loadAtTop: Load = async (maps, mapView, isAveraged, [signal, hold]) => {
  const read = (compact: boolean, own = signal) =>
    maps.surfaceWinds(
      mapView,
      { heights: WIND_HEIGHTS, withGround: true, withLift: true, isAveraged, compact },
      own,
      hold
    );
  /* Start compact wind with the lift. A coarsened lift mosaic can select a height outside the compact donor range:
     then stop the compact read at once and read full columns, rather than after it finishes. */
  const early = new AbortController();
  const stop = () => early.abort(signal.reason);
  signal.addEventListener('abort', stop, { once: true });
  const first = read(true, early.signal);
  let source: Awaited<ReturnType<typeof read>>;
  let liftAt: Awaited<ReturnType<typeof loadLift>>['at'];
  try {
    const lift = await loadLift(maps, mapView, signal, hold, { topOnly: isAveraged });
    liftAt = lift.at;
    if (lift.native) source = await first;
    else {
      early.abort();
      void first.then(
        s => s?.dispose(),
        () => {}
      );
      source = await read(false);
    }
  } catch (error) {
    early.abort();
    void first.then(
      s => s?.dispose(),
      () => {}
    );
    throw error;
  } finally {
    signal.removeEventListener('abort', stop);
  }
  if (!source) return blank('failed');
  /* the wind at a place and its level are read together */
  const last = new Cache<'last', ReturnType<typeof liftAt>>(1);
  const liftOver = ({ lat, lon }: LatLon) => last.of('last', () => liftAt(lat, lon), [lat, lon]);
  return {
    compact: source.compact,
    at(x, y) {
      const place = latLon([x, y]);
      const { lat, lon } = place;
      const at = (height: Height | 'lift'): MaybeWind => windOver(source, lat, lon, height) ?? undefined;
      const lift = liftOver(place);
      const top = topOf(lift);
      if (top === undefined) return undefined;
      if (top === null) return at('surface');
      if (top !== lift.base) return at('lift');
      const ground = source.groundAt(lat, lon);
      if (ground === null || top - ground > HIGHEST) return undefined;
      const { low, high, share } = heightsFor(top - ground, WIND_HEIGHTS);
      return high === null ? at(low) : mixed(at(low), at(high), share);
    },
    isAtSurface: (x, y) => topOf(liftOver(latLon([x, y]))) === null
  };
};
function loadOf(height: WindHeight): { readonly what: string; readonly load: Load } {
  if (height.kind === 'top') return { what: 'top', load: loadAtTop };
  if (height.kind === 'surface')
    return { what: 'surface', load: loadAt({ low: 'surface', high: null, share: 0 }, 'agl') };
  const [served, datum] =
    height.kind === 'sea' ? ([WIND_MSL_HEIGHTS, 'msl'] as const) : ([WIND_HEIGHTS, 'agl'] as const);
  return { what: `${datum}${height.metres}`, load: loadAt(heightsFor(height.metres, served), datum) };
}
/** An eligible native view can queue its neighbours before the first wind arrives. */
function mayProject(maps: MapSource, { run }: MapView['frame'], { kind }: WindHeight) {
  if (!maps.canWarmWind || run.isStored) return false;
  const grid = nativeGrid(run.build);
  const fine = fineGrid(run.build);
  return grid && (kind === 'surface' || (kind === 'top' && fine && topWindRatio(grid, fine)));
}
/** For places `step` world units apart, 0 for any place. */
export function windAtHeight(
  maps: MapSource,
  height: WindHeight,
  ms: number,
  { box, step }: Places,
  choice: Choice,
  immediate = false
): ReturnType<Feed['wind']> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { what, load: read } = loadOf(height);
  const { frame, view: area } = seen.value;
  const grid = nativeGrid(frame.run.build);
  const isAveraged = grid !== undefined && mayAverage(grid, area, step);
  /* Keep the original run, level and lift footprint. Wind columns dominate bytes, so round their margin
     to a sixteenth of the extent for TOL, which samples points exactly. Other heights cache 220 m bins and need the margin. In Stubai this keeps six of sixteen tiles, including the interpolation halo. */
  const local =
    height.kind === 'top' &&
    !isAveraged &&
    !frame.run.isStored &&
    grid?.kind === 'regular-latlon' &&
    !grid.wrapLongitude
      ? viewOf(box, 16)
      : null;
  const view = local ? { ...area, key: `${area.key}/${local.key}`, windBounds: local.bounds } : area;
  const answer = maps.read<WindField>({
    kind: 'wind',
    blend: true,
    immediate,
    frame,
    view,
    keepNeighbour: true,
    what: isAveraged ? `${what}/mean` : what,
    async load(signal, hold) {
      const loaded = await read(maps, { frame, view }, isAveraged, [signal, hold]);
      return isBlank(loaded) ? loaded : { ...loaded, from: frame.run, expiresAtMs: frame.run.build.expiresAtMs };
    },
    max: MAX_CACHED,
    repeat: () => windAtHeight(maps, height, ms, { box, step }, choice)
  });
  return answer.state === 'loading' && !isAveraged && mayProject(maps, frame, height)
    ? { state: 'loading', compact: true }
    : answer;
}
