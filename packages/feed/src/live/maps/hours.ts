/**
 * The hour at places of a view: what the marks of launches and lists of places are made of. It is read from the same tiles as the colours,
 * so a mark and the colour under it agree.
 */
import type { FieldMosaic, LiftMosaic, MosaicBox } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import type { LayerId } from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_SPREADS,
  CLOUD_TIER_MASK,
  CLOUD_TIER_SHIFT,
  PRECIP_STORM_MASK,
  PRECIP_STORM_SHIFT
} from '@av/contracts/wind-data';
import type { Box, LatLon } from '@av/pilot';
import { RULES, type Hour, type Level, type Storm } from '@av/sky';
import type { Choice, Standing } from '../../feed.ts';
import { blank, lackOf, mapReading, type Reading } from '../../reading.ts';
import { climbOf } from '../air.ts';
import { createOnce } from '../once.ts';
import type { RisksAt, Risky } from '../risks.ts';
import type { Door, Look, Shot } from './door.ts';
import { bits, changed, fineGrid, liftTops, nativeGrid, NOTHING, numbers, type Reader } from './tiles.ts';
import { windReader, type WindReader } from './winds.ts';

/** The hour at any place of a view: null outside the forecast, undefined while part of it is on its way. */
type HourAt = (place: Standing) => Hour | null | undefined;

/** Heights of the wind that make the air at a launch, metres above the real ground around it. */
const STACK = [100, 250, 500, 1000, 1500, 2000, 3000] as const;
/** The ground of the tiles lies so far below a launch on a slope, m. */
const UNDER = 25;
/** A slope wind is worked out no further down than this many times the lowest served layer. */
const DEEPEST = -3;
/** Winds this much apart in direction are one wind, as a cosine. */
const ONE_WAY = 0.8;

type Wind = readonly [east: number, north: number];
/**
 * Wind over a slope that starts below the lowest served height: the change with height just above goes on downwards. The 10 m wind stands on
 * the model's own ground, a smoothed valley floor far under the real slope. Blowing the same way, and harder, it reaches up to here. Another
 * way, there are two winds over each other, and which of them blows here is a guess.
 */
export function windDown(
  z: number,
  low: Level,
  next: Level,
  ten: Wind
): { readonly wind: Wind; readonly rough: boolean } {
  const share = Math.max(DEEPEST, (z - low.z) / (next.z - low.z));
  const wind: Wind = [low.u! + (next.u! - low.u!) * share, low.v! + (next.v! - low.v!) * share];
  const [here, there] = [Math.hypot(...wind), Math.hypot(...ten)];
  if (here >= there) return { wind, rough: false };
  const isOneWay = wind[0] * ten[0] + wind[1] * ten[1] >= ONE_WAY * here * there;
  return isOneWay ? { wind: ten, rough: false } : { wind, rough: true };
}

/** Everything the tiles say about a place. */
export interface Readers {
  readonly ground: Reader;
  readonly ten: WindReader;
  readonly stack: readonly (readonly [height: number, wind: WindReader])[];
  readonly gust: Reader;
  readonly rain: Reader;
  readonly storm: Reader;
  readonly cover: Reader;
  readonly lowCover: Reader;
  readonly climb: Reader;
  readonly top: Reader;
  readonly base: Reader;
  /** The kind of cumulus, as the server numbers them. */
  readonly tier: Reader;
}
function cloudsOf(tier: number | null): Hour['lift']['clouds'] {
  if (tier === null) return null;
  if (tier < CLOUD_CUMULUS) return 'none';
  return tier === CLOUD_SPREADS ? 'spread' : 'cumulus';
}
/** @internal */
export function hourAt(
  read: Readers,
  { at, hour }: Pick<Shot, 'at' | 'hour'>,
  { lat, lon, alt, flat }: Standing
): Hour | null {
  const land = read.ground(lat, lon);
  const ten = read.ten(lat, lon);
  if (land === null || !ten) return null;
  const levels = read.stack.flatMap(([height, wind]): Level[] => {
    const blows = wind(lat, lon);
    return blows ? [{ z: land + height, temp: null, dew: null, u: blows[0], v: blows[1], up: null }] : [];
  });
  /* a launch lower than the lowest wind gets a level of its own */
  const standing = (alt ?? Infinity) + RULES.overLaunch;
  const [low, next] = levels;
  const under = !flat && low && next && standing < low.z ? windDown(standing, low, next, ten) : null;
  const ground = under ? Math.min(land, standing - UNDER) : land;
  if (under) levels.unshift({ ...low!, z: standing, u: under.wind[0], v: under.wind[1] });
  const top = read.top(lat, lon);
  const lcl = read.base(lat, lon);
  const base = lcl !== null && lcl > ground ? lcl : null;
  const clouds = cloudsOf(read.tier(lat, lon));
  const capped = top !== null && base !== null && clouds !== null && clouds !== 'none';
  const lowCover = read.lowCover(lat, lon);
  /* the tiles say how much low cloud there is, not where: more of it than cumulus make may hang around a launch */
  const isHidden = base !== null && (lowCover ?? 0) > RULES.coverBroken;
  return {
    at,
    hour,
    rough: isHidden || (under !== null && under.rough),
    ground,
    pressure: null,
    temp: null,
    dew: null,
    u: ten[0],
    v: ten[1],
    gust: read.gust(lat, lon),
    rain: read.rain(lat, lon),
    storm: read.storm(lat, lon) as Storm | null,
    risks: null,
    cape: null,
    sight: null,
    cover: { all: read.cover(lat, lon), low: lowCover, mid: null, high: null },
    bands: { low: ground + 2000, mid: ground + 6000 },
    lift: { top: capped ? Math.min(top, base) : top, climb: read.climb(lat, lon), base, cloudTop: null, clouds },
    levels
  };
}

interface Held {
  readonly read: Readers;
  /** The view it was loaded for. */
  readonly key: string;
  free(): void;
}
async function loadWinds(source: WindDataSource, { shot, view }: Look, signal: AbortSignal): Promise<boolean> {
  const request = { build: shot.run.build, frame: shot.frame, bounds: view.bounds, height: 'surface' as const, signal };
  if ((await source.load(request)) !== 'ready') return false;
  await Promise.all([source.loadHeights(STACK, signal), source.warmTerrain(signal)]);
  return true;
}
/** Loads the tiles of a view. Null when it has no winds: without them there is nothing to judge. */
async function loadReaders(door: Door, look: Look, signal: AbortSignal): Promise<Held | null> {
  const { build } = look.shot.run;
  const [native, fine] = [nativeGrid(build)!, fineGrid(build)!];
  const source = door.wind();
  const held: MosaicBox[] = [];
  const free = (): void => {
    for (const mosaic of held.splice(0)) mosaic.release();
    source.dispose();
  };
  const keep = <M extends MosaicBox>(mosaic: M | null): M | null => {
    if (mosaic) held.push(mosaic);
    return mosaic;
  };
  const layer = async (id: LayerId): Promise<FieldMosaic | null> => keep(await door.layer(id, look, signal));
  const lift = async (): Promise<LiftMosaic | null> => keep(await door.lift(look, signal));
  try {
    const [rain, thermal, gust, cloud, cover, lowCover, tops, winds] = await Promise.all([
      layer('precip-rate'),
      layer('thermal-velocity'),
      layer('wind-gust-10m'),
      layer('surface-lcl-msl'),
      layer('cloud-cover-total'),
      layer('cloud-cover-low'),
      lift(),
      loadWinds(source, look, signal)
    ]);
    if (!winds) {
      free();
      return null;
    }
    const read = (mosaic: FieldMosaic | null): Reader => (mosaic ? numbers(mosaic, native) : NOTHING);
    const share = (mosaic: FieldMosaic | null): Reader => changed(read(mosaic), percent => percent / 100);
    return {
      free,
      key: look.view.key,
      read: {
        ground: (lat, lon) => source.groundAt(lat, lon),
        ten: windReader(source, 'surface'),
        stack: STACK.map(height => [height, windReader(source, height)] as const),
        gust: read(gust),
        rain: read(rain),
        storm: rain ? bits(rain, native, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) : NOTHING,
        cover: share(cover),
        lowCover: share(lowCover),
        climb: changed(read(thermal), climbOf),
        top: tops ? liftTops(tops, fine) : NOTHING,
        base: read(cloud),
        tier: cloud ? bits(cloud, native, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT) : NOTHING
      }
    };
  } catch (error) {
    free();
    throw error;
  }
}

export function createHours(door: Door, risks: Risky) {
  /* the same hour for the same tiles and checks, so a mark keeps its judgement between two draws */
  const once = createOnce();
  const readerOf = ({ read }: Held, shot: Shot, risksAt: RisksAt['of']): HourAt => {
    const made = new Map<string, Hour | null | undefined>();
    const make = (place: Standing): Hour | null | undefined => {
      const hour = hourAt(read, shot, place);
      if (!hour) return null;
      const own = risksAt(place);
      return own === undefined ? undefined : { ...hour, risks: own };
    };
    return place => {
      const key = `${place.lat},${place.lon},${place.alt},${place.flat}`;
      if (!made.has(key)) made.set(key, make(place));
      return made.get(key);
    };
  };
  /** `whose` place decides which run is read, and asks for the finest tiles. */
  const hoursIn = (
    box: Box,
    ms: number,
    choice: Choice,
    places: readonly Standing[],
    whose?: LatLon
  ): Reading<HourAt> => {
    const seen = door.look(box, ms, choice, whose);
    if (seen.state !== 'ready') return seen;
    const { shot, view } = seen.value;
    const { build } = shot.run;
    if (!nativeGrid(build) || !fineGrid(build)) return blank('failed');
    const look = { shot, view: whose ? { ...view, metresPerPixel: 1 } : view };
    const checks = risks(build, shot.frame, places);
    const answer = door.ask<Held>({
      kind: 'hours',
      about: `${shot.name}|${whose !== undefined}`,
      view,
      load: async signal => (await loadReaders(door, look, signal)) ?? blank('failed'),
      drop: ({ free }) => free(),
      most: 10,
      again: () => hoursIn(box, ms, choice, places, whose)
    });
    /* what lies outside of a view that stands in for this one */
    const beyond = lackOf(answer)?.state === 'loading' ? undefined : null;
    return mapReading(answer, held => {
      const at = once(held, checks.since, () => readerOf(held, shot, checks.of));
      return held.key === view.key ? at : place => at(place) ?? beyond;
    });
  };
  return hoursIn;
}
