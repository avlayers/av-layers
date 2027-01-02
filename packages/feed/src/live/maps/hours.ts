/**
 * The hour at many launches of a view, for their marks. It is read from the same tiles as the colours of the map, and from the column of the
 * model that the page of a launch shows. The winds are averages of the cells around it.
 */
import type { LayerId } from '@av/contracts/layers';
import { PRECIP_STORM_MASK, PRECIP_STORM_SHIFT, WIND_HEIGHTS } from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { RULES, type Hour, type Level, type Storm } from '@av/air';
import { Cache } from '@av/air/cache';
import type { Standing } from '../../feed.ts';
import { blank, lackOf, ready, worstLack, type Blank, type Reading } from '../../reading.ts';
import { fromRun } from '../../standin.ts';
import { bandsFrom, baseOver, shareOf } from '../air.ts';
import { viewOf } from '../view.ts';
import type { Column } from './column.ts';
import type { Columns } from './columns.ts';
import { leveled } from './level.ts';
import type { Hold } from './retained.ts';
import type { MapFrame, MapSource, MapView, Optional } from './source.ts';
import { loadLift, type LiftAt } from './thermals.ts';
import { bits, converted, numbers, type LayerTiles, type Reader } from './tiles.ts';
import { windsFrom, type Winds, type WindsAt } from './winds.ts';

/** The hour at any place of a view: null outside of the forecast, undefined while a part of it is loading. */
type HourAt = (place: Standing) => Hour | null | undefined;

/** Heights of the wind for the air at a launch, m above the ground of the tiles. */
const HEIGHTS = WIND_HEIGHTS.slice(0, -1);

/** The values of the tiles at a place. */
export interface Readers {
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
/** Without a column the ground of the model is not known. @internal */
export function hourAt(
  read: Readers,
  when: Pick<Hour, 'at' | 'hour' | 'validAt'>,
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
    ...when,
    rough: 'nearby',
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
    lift: { ...lift, base: lift.base === null || known === null ? lift.base : baseOver(lift.base, known) },
    levels: [...(known === null ? windBelow(winds, place) : []), ...winds.levels]
  };
}

/** A value whose tiles failed is not known. Without winds there is no assessment. */
async function loadReaders(
  maps: MapSource,
  mapView: MapView,
  signal: AbortSignal,
  hold: Hold,
  optional: Optional
): Promise<Readers | Blank> {
  const { build } = mapView.frame.run;
  const layer = (id: LayerId): Promise<LayerTiles | null> => optional(maps.layer(id, mapView, signal, hold));
  const [rain, gust, cover, lowCover, lift, winds] = await Promise.all([
    layer('precip-rate'),
    layer('wind-gust-10m'),
    layer('cloud-cover-total'),
    layer('cloud-cover-low'),
    loadLift(maps, mapView, signal, hold, { optional, climb: true }),
    maps.surfaceWinds(mapView, { heights: HEIGHTS, withGround: true, isAveraged: true }, signal, hold)
  ]);
  if (!winds) return blank('failed');
  return {
    winds: windsFrom(winds, HEIGHTS),
    bands: ground => bandsFrom(build, ground),
    gust: numbers(gust),
    rain: numbers(rain),
    storm: bits(rain, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT),
    cover: converted(numbers(cover), shareOf),
    lowCover: converted(numbers(lowCover), shareOf),
    lift: lift.at
  };
}

/** Greatest number of cached hours. */
const MAX = 4000;
/** A request for the hour at `places` in a box, from one run. */
interface HoursRequest {
  readonly box: Box;
  /** Of the map, for the level of its tiles. */
  readonly step: number;
  readonly frame: MapFrame;
  readonly places: readonly Standing[];
  /** Reads the same data from a newer run, which has another key. */
  readonly repeat: () => unknown;
}
export function createHours(maps: MapSource, columns: Columns) {
  /* returns the same hour for the same tiles and column, so its assessment stays cached */
  const hours = new Cache<string, Hour>(MAX);
  return ({ box, step, frame, places, repeat }: HoursRequest): Reading<HourAt> => {
    const view = leveled(viewOf(box), step, false);
    const { at: columnAt, lack } = columns(frame, places);
    const answer = maps.read<Readers>({
      kind: 'hours',
      frame,
      view,
      load: (...how) => loadReaders(maps, { frame, view }, ...how),
      max: 10,
      repeat
    });
    if (answer.state !== 'ready') return answer;
    const read = answer.value;
    /* the tiles of another view, which are used in place of this one, do not have all of its places */
    const outside = lackOf(answer)?.state === 'loading' ? undefined : null;
    const hourOver: HourAt = place => {
      const column = columnAt(place);
      if (column === undefined) return undefined;
      const { lat, lon, alt } = place;
      const when = { at: frame.at, hour: maps.hourOf(place, frame.at), validAt: frame.moment.now.at };
      const key = [frame.name, when.at, when.hour, lat, lon, alt].join('|');
      const make = () => fromRun(hourAt(read, when, place, column), frame.run.isWithdrawn);
      return hours.of(key, make, [read, column]) ?? outside;
    };
    return ready(hourOver, worstLack([lackOf(answer), lack]));
  };
}
