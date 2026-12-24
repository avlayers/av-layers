/**
 * What the forecast says over a whole view at one hour: the colours, the wind at a height, pressure lines, lines where winds meet, and
 * the hour at every launch on the map. All of it is read from the same map tiles, so a mark and the colour under it agree.
 */
import {
  FieldMapSource,
  LiftMapSource,
  type ApiClient,
  type FieldMosaic,
  type LiftMosaic,
  type MosaicBox,
  type PinnedBuild
} from '@av/client';
import { WindDataSource } from '@av/client/wind';
import { gridSpacingM, prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import {
  CONVERGENCE_LINE_MAX_SPACING_M,
  CONVERGENCE_SWATCH_TOP,
  convergenceTopMps,
  STATUS_MASK,
  STATUS_VALID,
  type LayerId
} from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_SPREADS,
  CLOUD_TIER_MASK,
  CLOUD_TIER_SHIFT,
  decodeLift,
  PRECIP_STORM_MASK,
  PRECIP_STORM_SHIFT,
  STAR_HAZARD_SHIFT,
  WIND_HEIGHTS,
  WIND_MSL_HEIGHTS
} from '@av/contracts/wind-data';
import { distance, latLon, xy, type LatLon, type Relief } from '@av/pilot';
import type { Hour, Level, Storm } from '@av/sky';
import { mix } from '@av/sky/math';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import type { Clock } from '../clock.ts';
import type { Box, Choice, Field, FieldId, Lines, Standing, WindField, WindHeight } from '../feed.ts';
import { blank, mapReading, ready, unserved, type Reading } from '../reading.ts';
import { climbOf } from './air.ts';
import type { Asks } from './asks.ts';
import { createOnce } from './once.ts';
import { createRisks } from './risks.ts';
import type { LiveRun, Runs } from './runs.ts';
import { crests, isolines, type Lattice } from './trace.ts';
import { viewOf, type View } from './view.ts';
import { frameAt } from './weeks.ts';

type Reader = (lat: number, lon: number) => number | null;
type MapOptions = ConstructorParameters<typeof FieldMapSource>[0];
interface Shot {
  readonly run: LiveRun;
  readonly frame: string;
  readonly at: number;
  readonly hour: number;
  readonly span: number;
}

const native = ({ manifest }: PinnedBuild): Grid | undefined =>
  manifest.surfaces.find(({ kind }) => kind === 'native')?.grid;
const fine = ({ manifest }: PinnedBuild): Grid | undefined =>
  manifest.surfaces.find(({ kind }) => kind === 'fine')?.grid;
const geometries = new WeakMap<Grid, GridGeometry>();
const geometryOf = (grid: Grid): GridGeometry => {
  let made = geometries.get(grid);
  if (!made) geometries.set(grid, (made = prepareGridGeometry(grid)));
  return made;
};

/** Reads a tile of numbers between its nodes. Beside a node without a value the nearest one speaks alone. */
function between(box: MosaicBox, grid: Grid, valueAt: (index: number) => number | null, blend: boolean): Reader {
  const geometry = geometryOf(grid);
  const { stride, originX, originY, width, height } = box;
  const levelWidth = Math.ceil(grid.width / stride);
  const node = (v: number) => (stride === 1 ? v : (v - (stride - 1) / 2) / stride);
  const read = (column: number, row: number): number | null => {
    let x = column - originX;
    const y = row - originY;
    if (grid.wrapLongitude && (x < 0 || x >= width)) x = ((x % levelWidth) + levelWidth) % levelWidth;
    return x < 0 || y < 0 || x >= width || y >= height ? null : valueAt(y * width + x);
  };
  return (lat, lon) => {
    const point = geometry.geographicToGrid(lat, lon);
    if (!point) return null;
    const x = node(point.x);
    const y = node(point.y);
    const nearest = read(Math.round(x), Math.round(y));
    if (nearest === null || !blend) return nearest;
    const x0 = Math.floor(x);
    const y0 = Math.floor(y);
    const a = x - x0;
    const b = y - y0;
    const p = read(x0, y0);
    const q = read(x0 + 1, y0);
    const r = read(x0, y0 + 1);
    const s = read(x0 + 1, y0 + 1);
    return p === null || q === null || r === null || s === null ? nearest : mix(mix(p, q, a), mix(r, s, a), b);
  };
}
const valid = (flags: number): boolean => (flags & STATUS_MASK) === STATUS_VALID;
/** A served layer as a reader: its number, or what its spare bits say. */
const numbers = (mosaic: FieldMosaic, grid: Grid): Reader => {
  const cover = mosaic.layer.startsWith('cloud-cover-');
  return between(
    mosaic,
    grid,
    i =>
      valid(mosaic.flags[i]!)
        ? ((cover ? mosaic.values[i]! & 0xff : mosaic.values[i]!) - mosaic.offset) / mosaic.scale
        : null,
    true
  );
};
const bits = (mosaic: FieldMosaic, grid: Grid, mask: number, shift: number): Reader =>
  between(mosaic, grid, i => (valid(mosaic.flags[i]!) ? (mosaic.flags[i]! & mask) >> shift : null), false);
const liftTops = (mosaic: LiftMosaic, grid: Grid): Reader =>
  between(mosaic, grid, i => (valid(mosaic.mslFlags[i]!) ? decodeLift(mosaic.msl[i]!) : null), true);

/** Which served layer a colour is made of, and how its numbers become ours. */
const RECIPES: Readonly<
  Record<
    Exclude<FieldId, 'top' | 'ridge'>,
    { readonly layer: LayerId; readonly reader: (mosaic: FieldMosaic, grid: Grid, build: PinnedBuild) => Reader }
  >
> = {
  climb: {
    layer: 'thermal-velocity',
    reader: (mosaic, grid) => {
      const read = numbers(mosaic, grid);
      return (lat, lon) => {
        const v = read(lat, lon);
        return v === null ? null : climbOf(v);
      };
    }
  },
  /* a cell where half the hours' hazards forbid flying has no stars, whatever its lift is */
  stars: {
    layer: 'star-rating',
    reader: (mosaic, grid) => {
      const read = numbers(mosaic, grid);
      const hazard = bits(mosaic, grid, 15 << STAR_HAZARD_SHIFT, STAR_HAZARD_SHIFT);
      return (lat, lon) => ((hazard(lat, lon) ?? 0) >= 8 ? 0 : read(lat, lon));
    }
  },
  vertical: { layer: 'bl-w', reader: numbers },
  cape: {
    layer: 'cape-jkg',
    reader: (mosaic, grid, { manifest }) => {
      const read = numbers(mosaic, grid);
      const parcel = manifest.descriptors.layers['cape-jkg']?.definition;
      const factor =
        parcel?.kind === 'cape' && parcel.parcel === 'mixed-layer' ? STAR_RATING_PARAMETERS.mixedLayerCapeFactor : 1;
      return (lat, lon) => {
        const v = read(lat, lon);
        return v === null ? null : v * factor;
      };
    }
  },
  sight: { layer: 'visibility', reader: numbers },
  gust: { layer: 'wind-gust-10m', reader: numbers },
  rain: { layer: 'precip-rate', reader: numbers },
  storm: { layer: 'precip-rate', reader: (mosaic, grid) => bits(mosaic, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) },
  base: {
    layer: 'surface-lcl-msl',
    reader: (mosaic, grid) => {
      const read = numbers(mosaic, grid);
      const tier = bits(mosaic, grid, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT);
      return (lat, lon) => ((tier(lat, lon) ?? 0) >= CLOUD_CUMULUS ? read(lat, lon) : null);
    }
  },
  cover: {
    layer: 'cloud-cover-total',
    reader: (mosaic, grid) => {
      const read = numbers(mosaic, grid);
      return (lat, lon) => {
        const v = read(lat, lon);
        return v === null ? null : v / 100;
      };
    }
  },
  'low-cloud': {
    layer: 'cloud-cover-low',
    reader: (mosaic, grid) => {
      const read = numbers(mosaic, grid);
      return (lat, lon) => {
        const v = read(lat, lon);
        return v === null ? null : v / 100;
      };
    }
  }
};
/** Heights of the wind that make the air at a launch, metres above the model's ground. */
const STACK = [100, 250, 500, 1000, 1500, 2000, 3000] as const;
/** Metres over the ground that stand for the wind at launch height on the whole map. */
const LAUNCH_AGL = 100;
/** Slope lift: the wind 50 m up, between the 10 m and the 100 m wind on a logarithmic scale; a glider's sink; how much rough ground takes. */
const AT_50M = Math.log(5) / Math.log(10);
const SINK = 1;
const STEEP = 0.85;
const WAIT = 90;
const around = (metres: number, list: readonly number[]): readonly [number, number, number] => {
  const i = list.findIndex(z => z >= metres);
  if (i < 0) return [list.at(-1)!, list.at(-1)!, 0];
  if (i === 0 || list[i] === metres) return [list[i]!, list[i]!, 0];
  return [list[i - 1]!, list[i]!, (metres - list[i - 1]!) / (list[i]! - list[i - 1]!)];
};

/** The hour at any place of a view: null outside the forecast, undefined while part of it is on its way. */
type HourAt = (place: Standing) => Hour | null | undefined;
/**
 * Wind over a slope that starts below the lowest served height. The model's own ground there is a smoothed valley floor far under the real one, so
 * its calm 10 m wind says nothing about the slope: the change with height just above goes on downwards instead, until the 10 m wind is reached.
 */
export function windDown(
  z: number,
  low: Level,
  next: Level,
  ten: readonly [number, number]
): readonly [number, number] {
  const k = Math.max(-3, (z - low.z) / (next.z - low.z));
  const u = low.u! + (next.u! - low.u!) * k;
  const v = low.v! + (next.v! - low.v!) * k;
  return u * low.u! + v * low.v! <= 0 || Math.hypot(u, v) < Math.hypot(...ten) ? ten : [u, v];
}

export function createMaps({
  api,
  asks,
  runs,
  clockOf,
  source,
  relief
}: {
  readonly api: ApiClient;
  readonly asks: Asks;
  readonly runs: Runs;
  readonly clockOf: (place: LatLon) => Clock;
  readonly source: MapOptions;
  readonly relief: (view: Box, cell: number) => Reading<Relief>;
}) {
  const fields = new FieldMapSource(source);
  const lifts = new LiftMapSource(source);
  const once = createOnce();
  const risks = createRisks(api, asks, (build, { lat, lon }) => {
    const grid = native(build);
    const point = grid && geometryOf(grid).geographicToGrid(lat, lon);
    return point ? `${Math.round(point.x)},${Math.round(point.y)}` : null;
  });
  /** The run and the frame that stand for `t` over a place: the finest one that has maps for it. */
  function shotAt(place: LatLon, t: number, choice: Choice): Reading<Shot> {
    const chain = runs.chain(place, choice);
    if (chain.state !== 'ready') return chain;
    const clock = clockOf(place);
    const ms = clock.ms(t);
    const noon = clock.ms(Math.floor(t / 24) * 24 + 14);
    const order = [...chain.value].sort((a, b) => Number(b.end >= noon) - Number(a.end >= noon));
    let reached = false;
    for (const run of order) {
      const frame = frameAt(run.build, ms);
      reached ||= frame !== null;
      if (frame?.shown)
        return ready({
          run,
          frame: frame.id,
          at: frame.at,
          hour: ((clock.t(frame.at) % 24) + 24) % 24,
          span: frame.span
        });
    }
    return reached ? unserved('map-days') : blank('outside');
  }
  /** An answer for a view; while it loads, the one for the view before it stands in. */
  function over<T>(
    name: string,
    about: string,
    view: View,
    load: (signal: AbortSignal) => Promise<T | Reading<never>>,
    drop: (value: T) => void,
    most: number
  ): Reading<T> {
    const reading = asks.ask<T>(name, `${about}|${view.key}`, load, { most, drop, wait: WAIT });
    return reading.state === 'loading' ? (asks.like<T>(name, `${about}|`) ?? reading) : reading;
  }
  interface Held<M> {
    readonly mosaic: M;
    readonly read: Reader;
  }
  const release = ({ mosaic }: Held<MosaicBox>): void => mosaic.release();
  const mosaicOf = (
    layer: LayerId,
    { run: { build }, frame }: Shot,
    { bounds, metresPerPixel }: View,
    signal: AbortSignal
  ): Promise<FieldMosaic | 'unavailable'> =>
    fields.load({ build, frame, layer, bounds, metresPerPixel, priority: 'foreground', signal });
  const asField = (read: Reader): Field => ({
    at: (x, y) => {
      const { lat, lon } = latLon([x, y]);
      return read(lat, lon);
    }
  });

  const windSource = () =>
    new WindDataSource(source.baseUrl, {
      cache: source.cache,
      ...(source.budget ? { budget: source.budget } : {}),
      ...(source.fetchImpl ? { fetchImpl: source.fetchImpl } : {}),
      ...(source.request ? { request: source.request } : {}),
      coalesceSpans: true,
      priority: 'foreground'
    });
  type Blow = (lat: number, lon: number) => readonly [number, number] | null;
  const blow = (wind: WindDataSource, height: number | 'surface' | 'lift', reference: 'agl' | 'msl' = 'agl'): Blow => {
    const field = wind.field(height, reference);
    return (lat, lon) => {
      const { u, v } = field.sample(lat, lon);
      return u === null || v === null ? null : [u, v];
    };
  };

  const self = {
    shotAt,
    field(id: FieldId, t: number, box: Box, choice: Choice): Reading<Field> {
      const view = viewOf(box);
      const shot = shotAt(view.middle, t, choice);
      if (shot.state !== 'ready') return shot;
      const {
        run: { build },
        frame
      } = shot.value;
      const about = `${build.manifest.buildId}|${frame}|${id}`;
      if (id === 'ridge') return self.ridge(t, box, choice);
      if (id === 'top') {
        const grid = fine(build);
        if (!grid) return blank('failed');
        return mapReading(
          over<Held<LiftMosaic> & { readonly field: Field }>(
            'lift',
            about,
            view,
            async signal => {
              const mosaic = await lifts.load({
                build,
                frame,
                bounds: view.bounds,
                metresPerPixel: view.metresPerPixel,
                priority: 'foreground',
                signal
              });
              if (mosaic === 'unavailable') return blank('failed');
              const read = liftTops(mosaic, grid);
              return { mosaic, read, field: asField(read) };
            },
            release,
            10
          ),
          ({ field }) => field
        );
      }
      const { layer, reader } = RECIPES[id];
      const grid = native(build);
      if (!grid || !build.manifest.layers.includes(layer)) return id === 'sight' ? unserved('sight') : blank('failed');
      return mapReading(
        over<Held<FieldMosaic> & { readonly field: Field }>(
          'field',
          about,
          view,
          async signal => {
            const mosaic = await mosaicOf(layer, shot.value, view, signal);
            if (mosaic === 'unavailable') return id === 'sight' ? unserved('sight') : blank('failed');
            const read = reader(mosaic, grid, build);
            return { mosaic, read, field: asField(read) };
          },
          release,
          36
        ),
        ({ field }) => field
      );
    },
    wind(height: WindHeight, t: number, box: Box, choice: Choice): Reading<WindField> {
      const view = viewOf(box);
      const shot = shotAt(view.middle, t, choice);
      if (shot.state !== 'ready') return shot;
      const {
        run: { build },
        frame
      } = shot.value;
      const sea = height.kind === 'sea';
      const [low, high, share] =
        height.kind === 'sea'
          ? around(height.metres, WIND_MSL_HEIGHTS)
          : height.kind === 'ground'
            ? around(height.metres, WIND_HEIGHTS)
            : [LAUNCH_AGL, LAUNCH_AGL, 0];
      const reference = sea ? 'msl' : 'agl';
      return mapReading(
        over<{ readonly wind: WindDataSource; readonly field: WindField }>(
          'wind',
          `${build.manifest.buildId}|${frame}|${height.kind === 'top' ? 'top' : `${reference}${low}-${high}*${share.toFixed(3)}`}`,
          view,
          async signal => {
            const wind = windSource();
            const first = height.kind === 'top' ? ('lift' as const) : low;
            try {
              if (
                (await wind.load({ build, frame, bounds: view.bounds, height: first, reference, signal })) !== 'ready'
              ) {
                wind.dispose();
                return blank('failed');
              }
              if (high !== low) await wind.loadHeight(high, signal, false, reference);
              const a = blow(wind, first, reference);
              const b = high !== low ? blow(wind, high, reference) : null;
              return {
                wind,
                field: {
                  at(x, y) {
                    const { lat, lon } = latLon([x, y]);
                    const p = a(lat, lon);
                    const q = b?.(lat, lon);
                    return !b
                      ? p
                      : p && q
                        ? [mix(p[0], q[0], share), mix(p[1], q[1], share)]
                        : share > 0.5
                          ? (q ?? null)
                          : p;
                  }
                }
              };
            } catch (error) {
              wind.dispose();
              throw error;
            }
          },
          ({ wind }) => wind.dispose(),
          10
        ),
        ({ field }) => field
      );
    },
    /** Air pushed up a slope: the wind 50 m over the ground against the fall of the land, less a glider's own sink. */
    ridge(t: number, box: Box, choice: Choice): Reading<Field> {
      const view = viewOf(box);
      const shot = shotAt(view.middle, t, choice);
      if (shot.state !== 'ready') return shot;
      const {
        run: { build },
        frame
      } = shot.value;
      const cell = Math.max(90, view.metresPerPixel * 2);
      const land = relief(view.box, cell);
      if (land.state !== 'ready') return land;
      return mapReading(
        over<{ readonly wind: WindDataSource; readonly field: Field }>(
          'ridge',
          `${build.manifest.buildId}|${frame}`,
          view,
          async signal => {
            const wind = windSource();
            try {
              if ((await wind.load({ build, frame, bounds: view.bounds, height: 'surface', signal })) !== 'ready') {
                wind.dispose();
                return blank('failed');
              }
              await wind.loadHeights([100], signal);
              const low = blow(wind, 'surface');
              const high = blow(wind, 100);
              const ground = land.value;
              return {
                wind,
                field: {
                  at(x, y) {
                    const { lat, lon } = latLon([x, y]);
                    const a = low(lat, lon);
                    const b = high(lat, lon);
                    const metres = 111_320 * (360 / 368_640) * Math.cos((lat * Math.PI) / 180);
                    const step = Math.max(1, cell / metres);
                    const west = ground.at(x - step, y);
                    const east = ground.at(x + step, y);
                    const north = ground.at(x, y - step);
                    const south = ground.at(x, y + step);
                    if (!a || !b || west === null || east === null || north === null || south === null) return null;
                    const gx = (east - west) / (2 * step * metres);
                    const gy = (north - south) / (2 * step * metres);
                    const rise = mix(a[0], b[0], AT_50M) * gx + mix(a[1], b[1], AT_50M) * gy;
                    /* a face steeper than this breaks the flow, so its lift counts no higher */
                    return Math.max(
                      -3,
                      rise > 0 ? rise * Math.min(1, STEEP / Math.max(STEEP, Math.hypot(gx, gy))) - SINK : rise
                    );
                  }
                }
              };
            } catch (error) {
              wind.dispose();
              throw error;
            }
          },
          ({ wind }) => wind.dispose(),
          6
        ),
        ({ field }) => field
      );
    },
    /** Reads the hour at `places` inside a box: what the marks of launches and lists of places are made of. `whose` place decides which run is read, the middle by default. */
    hours(box: Box, t: number, choice: Choice, places: readonly Standing[], whose?: LatLon): Reading<HourAt> {
      const view = viewOf(box);
      const shot = shotAt(whose ?? view.middle, t, choice);
      const close = whose !== undefined;
      if (shot.state !== 'ready') return shot;
      const {
        run: { build },
        frame,
        at,
        hour,
        span
      } = shot.value;
      const grid = native(build);
      const top = fine(build);
      const look = close ? { ...view, metresPerPixel: 1 } : view;
      if (!grid || !top) return blank('failed');
      const checks = risks(build, frame, places);
      return mapReading(
        over<{ readonly hour: (place: Standing) => Hour | null; free(): void }>(
          'hours',
          `${build.manifest.buildId}|${frame}|${close}`,
          look,
          async signal => {
            const wind = windSource();
            const held: MosaicBox[] = [];
            const free = (): void => {
              for (const mosaic of held.splice(0)) mosaic.release();
              wind.dispose();
            };
            try {
              const layer = async (id: LayerId): Promise<FieldMosaic | null> => {
                if (!build.manifest.layers.includes(id)) return null;
                const mosaic = await mosaicOf(id, shot.value, look, signal);
                if (mosaic === 'unavailable') return null;
                held.push(mosaic);
                return mosaic;
              };
              const [rain, thermal, gust, cloud, cover, low, lift, blows] = await Promise.all([
                layer('precip-rate'),
                layer('thermal-velocity'),
                layer('wind-gust-10m'),
                layer('surface-lcl-msl'),
                layer('cloud-cover-total'),
                layer('cloud-cover-low'),
                lifts
                  .load({
                    build,
                    frame,
                    bounds: look.bounds,
                    metresPerPixel: look.metresPerPixel,
                    priority: 'foreground',
                    signal
                  })
                  .then(mosaic => {
                    if (mosaic === 'unavailable') return null;
                    held.push(mosaic);
                    return mosaic;
                  }),
                wind.load({ build, frame, bounds: look.bounds, height: 'surface', signal }).then(async state => {
                  if (state !== 'ready') return false;
                  await Promise.all([wind.loadHeights(STACK, signal), wind.warmTerrain(signal)]);
                  return true;
                })
              ]);
              if (!blows) {
                free();
                return blank('failed');
              }
              const read = (mosaic: FieldMosaic | null): Reader => (mosaic ? numbers(mosaic, grid) : () => null);
              const storms = rain ? bits(rain, grid, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) : () => null;
              const tiers = cloud ? bits(cloud, grid, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT) : () => null;
              const [wet, rising, gusts, lcl, all, lows] = [
                read(rain),
                read(thermal),
                read(gust),
                read(cloud),
                read(cover),
                read(low)
              ];
              const tops = lift ? liftTops(lift, top) : () => null;
              const over10 = blow(wind, 'surface');
              const stack = STACK.map(height => [height, blow(wind, height)] as const);
              return {
                free,
                hour({ lat, lon, alt, flat }): Hour | null {
                  const land = wind.groundAt(lat, lon);
                  const ten = over10(lat, lon);
                  if (land === null || !ten) return null;
                  const levels = stack.flatMap(([height, one]): Level[] => {
                    const w = one(lat, lon);
                    return w ? [{ z: land + height, temp: null, dew: null, u: w[0], v: w[1], up: null }] : [];
                  });
                  const at30 = (alt ?? Infinity) + 30;
                  const [low, next] = levels;
                  const slope = !flat && low && next && at30 < low.z;
                  const ground = slope ? Math.min(land, at30 - 25) : land;
                  if (slope) {
                    const [u, v] = windDown(at30, low, next, ten);
                    levels.unshift({ ...low, z: at30, u, v });
                  }
                  const velocity = rising(lat, lon);
                  const tier = tiers(lat, lon);
                  const base = lcl(lat, lon);
                  const dry = tops(lat, lon);
                  const cloudy = tier !== null && tier >= CLOUD_CUMULUS;
                  const share = (v: number | null) => (v === null ? null : v / 100);
                  return {
                    at,
                    hour,
                    span,
                    outlook: false,
                    ground,
                    pressure: null,
                    temp: null,
                    dew: null,
                    u: ten[0],
                    v: ten[1],
                    gust: gusts(lat, lon),
                    rain: wet(lat, lon),
                    storm: storms(lat, lon) as Storm | null,
                    risks: null,
                    cape: null,
                    sight: null,
                    cover: { all: share(all(lat, lon)), low: share(lows(lat, lon)), mid: null, high: null },
                    bands: { low: ground + 2000, mid: ground + 6000 },
                    lift: {
                      top: dry !== null && cloudy && base !== null && base > ground ? Math.min(dry, base) : dry,
                      climb: velocity === null ? null : climbOf(velocity),
                      base: base !== null && base > ground ? base : null,
                      cloudTop: null,
                      clouds: tier === null ? null : !cloudy ? 'none' : tier === CLOUD_SPREADS ? 'spread' : 'cumulus'
                    },
                    levels
                  };
                }
              };
            } catch (error) {
              free();
              throw error;
            }
          },
          ({ free }) => free(),
          10
        ),
        ({ hour: read }) =>
          once(read, checks.since, (): HourAt => place => {
            const air = read(place);
            const own = checks.of(place);
            return air && own !== undefined ? { ...air, risks: own } : air && undefined;
          })
      );
    },
    lines(id: 'pressure' | 'meeting', t: number, box: Box, choice: Choice): Reading<Lines> {
      const view = viewOf(box);
      const shot = shotAt(view.middle, t, choice);
      if (shot.state !== 'ready') return shot;
      const {
        run: { build },
        frame
      } = shot.value;
      const about = `${build.manifest.buildId}|${frame}|${id}`;
      const [x0, y0, x1, y1] = view.box;
      if (id === 'pressure') {
        if (!build.manifest.layers.includes('mslp-hpa')) return blank('failed');
        return over<Lines>(
          'lines',
          about,
          view,
          async signal => {
            const cols = 8;
            const rows = 8;
            const at = (i: number, j: number) =>
              [x0 + ((x1 - x0) * i) / (cols - 1), y0 + ((y1 - y0) * j) / (rows - 1)] as const;
            const points = Array.from({ length: cols * rows }, (_, n) => {
              const { lat, lon } = latLon(at(n % cols, Math.floor(n / cols)));
              return { lat: Math.round(lat * 1e4) / 1e4, lon: Math.round((((lon + 540) % 360) - 180) * 1e4) / 1e4 };
            });
            const { points: read } = await api.samples(build, {
              points,
              frames: [frame],
              layers: ['mslp-hpa'],
              signal
            });
            const v = read.map(({ sample }) => {
              const cell = sample.frames[0]?.layers['mslp-hpa'];
              return cell?.status === 'valid' && cell.value !== null ? cell.value : NaN;
            });
            return {
              lines: levelsOf({ cols, rows, v }).flatMap(([value, lattice, up]) =>
                isolines(lattice, value)
                  .filter(line => line.length > 3)
                  .map(line => ({ value, points: line.map(([i, j]) => at(i / up, j / up)) }))
              )
            };
          },
          () => {},
          12
        );
      }
      const grid = native(build);
      if (
        !grid ||
        gridSpacingM(grid) > CONVERGENCE_LINE_MAX_SPACING_M ||
        !build.manifest.layers.includes('bl-convergence')
      )
        return unserved('meeting');
      return over<Lines>(
        'lines',
        about,
        view,
        async signal => {
          const mosaic = await mosaicOf('bl-convergence', shot.value, view, signal);
          if (mosaic === 'unavailable') return unserved('meeting');
          try {
            const spacing = gridSpacingM(grid);
            const { stride, originX, originY, width: cols, height: rows } = mosaic;
            const geometry = geometryOf(grid);
            const least = (0.49 * convergenceTopMps(spacing)) / CONVERGENCE_SWATCH_TOP;
            const v = Float64Array.from({ length: cols * rows }, (_, i) =>
              valid(mosaic.flags[i]!) ? (mosaic.values[i]! - mosaic.offset) / mosaic.scale : 0
            );
            const place = ([i, j]: readonly [number, number]) => {
              const point = geometry.gridToGeographic(
                (originX + i) * stride + (stride - 1) / 2,
                (originY + j) * stride + (stride - 1) / 2
              );
              return point && xy(point.lat, point.lon);
            };
            const lines = crests({ cols, rows, v }, least).map(line => ({
              value: null,
              points: line.flatMap(dot => {
                const at = place(dot);
                return at ? [at] : [];
              })
            }));
            return {
              lines: lines.filter(({ points }) => points.length > 1 && distance(points[0]!, points.at(-1)!) >= 6000)
            };
          } finally {
            mosaic.release();
          }
        },
        () => {},
        12
      );
    },
    dispose() {
      fields.dispose();
      lifts.dispose();
    }
  };
  return self;
}
export type Maps = ReturnType<typeof createMaps>;

/** Every second hectopascal between the lowest and the highest value, on a lattice four times as fine and gently rounded. */
function levelsOf({ cols, rows, v }: Lattice): readonly (readonly [number, Lattice, number])[] {
  const up = 4;
  const wide = (cols - 1) * up + 1;
  const high = (rows - 1) * up + 1;
  const fine = new Float64Array(wide * high);
  const read = (i: number, j: number) =>
    v[Math.max(0, Math.min(rows - 1, j)) * cols + Math.max(0, Math.min(cols - 1, i))]!;
  const spline = (a: number, b: number, c: number, d: number, t: number) =>
    Math.min(
      Math.max(b, c),
      Math.max(
        Math.min(b, c),
        0.5 * (2 * b + (c - a) * t + (2 * a - 5 * b + 4 * c - d) * t * t + (3 * b - a - 3 * c + d) * t ** 3)
      )
    );
  for (let y = 0; y < high; y++)
    for (let x = 0; x < wide; x++) {
      const i = Math.min(cols - 2, Math.floor(x / up));
      const j = Math.min(rows - 2, Math.floor(y / up));
      const a = x / up - i;
      const b = y / up - j;
      const across = [-1, 0, 1, 2].map(dy =>
        spline(read(i - 1, j + dy), read(i, j + dy), read(i + 1, j + dy), read(i + 2, j + dy), a)
      );
      fine[y * wide + x] = spline(across[0]!, across[1]!, across[2]!, across[3]!, b);
    }
  const known = [...(v as number[])].filter(Number.isFinite);
  const low = Math.ceil(Math.min(...known) / 2) * 2;
  const most = Math.floor(Math.max(...known) / 2) * 2;
  const out: [number, Lattice, number][] = [];
  for (let level = low; level <= most; level += 2) out.push([level, { cols: wide, rows: high, v: fine }, up]);
  return out;
}
