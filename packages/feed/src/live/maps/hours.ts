/**
 * The hour at the places of a view, for the marks of launches and for lists. It is read from the same tiles as the colours of the map, and
 * from the column of the model that the page of a launch shows.
 */
import type { FieldMosaic } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { PRECIP_STORM_MASK, PRECIP_STORM_SHIFT } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { RULES, type Hour, type Level, type Storm } from '@av/sky';
import type { Standing } from '../../feed.ts';
import { blank, lackOf, ready, worstLack, type Blank, type Reading } from '../../reading.ts';
import { bandsFrom } from '../air.ts';
import { fineGrid, nativeGrid } from '../cells.ts';
import { createPairCache } from '../paircache.ts';
import { viewOf } from '../view.ts';
import type { Column } from './column.ts';
import type { Columns } from './columns.ts';
import type { Hold } from './retained.ts';
import type { MapFrame, MapSource, MapView, Optional } from './source.ts';
import { loadLift, type LiftAt } from './thermals.ts';
import { bits, converted, NOTHING, numbers, type Reader } from './tiles.ts';
import { windsFrom, type Winds, type WindsAt } from './winds.ts';

/** The hour at any place of a view: null outside of the forecast, undefined while a part of it is loading. */
type HourAt = (place: Standing) => Hour | null | undefined;

/** Heights of the wind for the air at a launch, m above the real ground. */
const HEIGHTS = [20, 100, 250, 500, 1000, 1500, 2000, 3000] as const;

/** The values of the tiles at a place. */
export interface Readers {
  /** The winds are averages, so the wind at a launch can be stronger. */
  readonly isAveraged: boolean;
  readonly winds: WindsAt;
  /** Tops of the low and the middle clouds over a ground, m above the sea. */
  readonly bands: (ground: number) => Hour['bands'];
  readonly gust: Reader;
  readonly rain: Reader;
  readonly storm: Reader;
  readonly cover: Reader;
  readonly lowCover: Reader;
  readonly lift: LiftAt;
}
/**
 * The wind at a launch below the winds of the tiles, if the ground of the model is not known: the stronger one of the lowest wind and the
 * 10 m wind.
 */
function windBelow({ low, levels: [first] }: Winds, { alt }: Standing): readonly Level[] {
  const z = (alt ?? Infinity) + RULES.overLaunch;
  if (!first || z >= first.z) return [];
  const [u, v] = Math.hypot(...low) > Math.hypot(first.u!, first.v!) ? low : [first.u!, first.v!];
  return [{ ...first, z, u, v }];
}
/** Without a column the ground of the model is not known, and the result is rough. @internal */
export function hourAt(
  read: Readers,
  { at, hour }: Pick<Hour, 'at' | 'hour'>,
  place: Standing,
  column: Column | null
): Hour | null {
  const { lat, lon, alt } = place;
  const winds = read.winds(lat, lon);
  if (!winds) return null;
  const land = Math.min(winds.ground, alt ?? Infinity);
  const known = column?.ground ?? null;
  const ground = known ?? land;
  const here = { rain: read.rain(lat, lon), gust: read.gust(lat, lon) };
  const { risks, stars } = column?.checks(here) ?? { risks: null, stars: null };
  const lift = read.lift(lat, lon);
  return {
    at,
    hour,
    rough: read.isAveraged || known === null,
    ground,
    pressure: null,
    temp: null,
    dew: null,
    u: winds.low[0],
    v: winds.low[1],
    ...here,
    storm: read.storm(lat, lon) as Storm | null,
    risks,
    cape: null,
    stars,
    sight: column?.sight ?? null,
    cover: { all: read.cover(lat, lon), low: read.lowCover(lat, lon), mid: column?.mid ?? null, high: null },
    bands: read.bands(ground),
    /* a cloud on the ground is fog */
    lift: { ...lift, base: lift.base === null || known === null ? lift.base : Math.max(lift.base, known) },
    levels: [...(known === null ? windBelow(winds, place) : []), ...winds.levels]
  };
}

/** The tiles of a view as they were loaded, and the key of the view. */
interface Loaded {
  readonly read: Readers;
  readonly key: string;
}
/** A value whose tiles failed is not known. Without winds there is no assessment. */
async function loadReaders(
  maps: MapSource,
  mapView: MapView,
  signal: AbortSignal,
  hold: Hold,
  optional: Optional
): Promise<Loaded | Blank> {
  const { build } = mapView.frame.run;
  const native = nativeGrid(build)!;
  const layer = (id: LayerId): Promise<FieldMosaic | null> => optional(maps.layer(id, mapView, signal, hold));
  const [rain, gust, cover, lowCover, lift, winds] = await Promise.all([
    layer('precip-rate'),
    layer('wind-gust-10m'),
    layer('cloud-cover-total'),
    layer('cloud-cover-low'),
    loadLift(maps, mapView, signal, hold, optional),
    maps.surfaceWinds(mapView, { heights: HEIGHTS, withGround: true }, signal, hold)
  ]);
  if (!winds || !lift) return blank('failed');
  const read = (mosaic: FieldMosaic | null, id: LayerId): Reader => (mosaic ? numbers(mosaic, native, id) : NOTHING);
  const share = (mosaic: FieldMosaic | null, id: LayerId): Reader => converted(read(mosaic, id), value => value / 100);
  return {
    key: mapView.view.key,
    read: {
      /* the winds of a wide view, and most winds that are stored on the phone */
      isAveraged: winds.overviewStride !== null,
      winds: windsFrom(winds, HEIGHTS),
      bands: ground => bandsFrom(build, ground),
      gust: read(gust, 'wind-gust-10m'),
      rain: read(rain, 'precip-rate'),
      storm: rain ? bits(rain, native, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) : NOTHING,
      cover: share(cover, 'cloud-cover-total'),
      lowCover: share(lowCover, 'cloud-cover-low'),
      lift
    }
  };
}

/** A request for the hour at `places` in a box, from one run. */
interface HoursRequest {
  readonly box: Box;
  readonly frame: MapFrame;
  readonly places: readonly Standing[];
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat: () => unknown;
}
export function createHours(maps: MapSource, columns: Columns) {
  /* returns the same hour for the same tiles and columns, so its assessment stays cached */
  const once = createPairCache();
  const readerOf = ({ read }: Loaded, of: ReturnType<Columns>['of']) => {
    const made = new Map<string, Hour | null | undefined>();
    const make = (place: Standing, ms: number): Hour | null | undefined => {
      const column = of(place);
      return column === undefined ? undefined : hourAt(read, { at: ms, hour: maps.hourOf(place, ms) }, place, column);
    };
    return (place: Standing, ms: number): Hour | null | undefined => {
      const key = `${ms},${place.lat},${place.lon},${place.alt}`;
      if (!made.has(key)) made.set(key, make(place, ms));
      return made.get(key);
    };
  };
  return ({ box, frame, places, repeat }: HoursRequest): Reading<HourAt> => {
    const { build } = frame.run;
    if (!nativeGrid(build) || !fineGrid(build)) return blank('failed');
    const view = viewOf(box);
    const { of, since, lack } = columns(frame, places, view.key);
    const answer = maps.read<Loaded>({
      kind: 'hours',
      frame,
      view,
      load: (signal, hold, optional) => loadReaders(maps, { frame, view }, signal, hold, optional),
      max: 10,
      repeat
    });
    if (answer.state !== 'ready') return answer;
    const loaded = answer.value;
    const at = once(loaded, since, () => readerOf(loaded, of));
    /* places outside of a view that is used in place of this one */
    const beyond = lackOf(answer)?.state === 'loading' ? undefined : null;
    const hourOver: HourAt = place => {
      const hour = at(place, frame.at);
      return hour === null && loaded.key !== view.key ? beyond : hour;
    };
    return ready(hourOver, worstLack([lackOf(answer), lack]));
  };
}
