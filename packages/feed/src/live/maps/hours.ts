/**
 * The hour at places of a view: what the marks of launches and lists of places are made of. It is read from the same tiles as the colours,
 * so a mark and the colour under it agree.
 */
import type { FieldMosaic } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import {
  CLOUD_CUMULUS,
  CLOUD_SPREADS,
  CLOUD_TIER_MASK,
  CLOUD_TIER_SHIFT,
  PRECIP_STORM_MASK,
  PRECIP_STORM_SHIFT
} from '@av/contracts/wind-data';
import type { Box } from '@av/pilot';
import { RULES, type Hour, type Level, type Storm } from '@av/sky';
import type { Standing } from '../../feed.ts';
import { blank, lackOf, mapReading, type Blank, type Reading } from '../../reading.ts';
import { usable } from '../air.ts';
import { fineGrid, nativeGrid } from '../cells.ts';
import { createOnce } from '../once.ts';
import { viewOf } from '../view.ts';
import type { Checked, Checks } from './checks.ts';
import type { Door, Look, Shot } from './door.ts';
import type { Hold } from './hold.ts';
import { bits, changed, liftTops, noneIn, NOTHING, numbers, type Reader } from './tiles.ts';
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
  /** Of the thermals, m/s. */
  readonly velocity: Reader;
  readonly top: Reader;
  /** The model says that nothing carries. */
  readonly isNone: (lat: number, lon: number) => boolean;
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
  { at, hour }: Pick<Hour, 'at' | 'hour'>,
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
  const base = lcl === null ? null : Math.max(lcl, ground);
  const clouds = cloudsOf(read.tier(lat, lon));
  const lift = usable({
    velocity: read.velocity(lat, lon),
    top,
    depth: top === null ? null : top - land,
    isNone: read.isNone(lat, lon),
    base: clouds === null || clouds === 'none' ? null : base
  });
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
    lift: { ...lift, base, cloudTop: null, clouds },
    levels
  };
}

/** What the tiles do not hold comes from the checks; nothing where nobody checked. */
const withChecks = (hour: Hour, checked: Checked | null): Hour =>
  checked ? { ...hour, risks: checked.risks, sight: checked.sight, cover: { ...hour.cover, mid: checked.mid } } : hour;

/** The tiles of a view as they were loaded, and the view's own key. */
interface Loaded {
  readonly read: Readers;
  readonly key: string;
}
async function loadReaders(door: Door, look: Look, signal: AbortSignal, hold: Hold): Promise<Loaded | Blank> {
  const { shot, view } = look;
  const { build } = shot.run;
  const [native, fine] = [nativeGrid(build)!, fineGrid(build)!];
  const source = door.wind(hold);
  const loadWinds = async (): Promise<boolean> => {
    const request = { build, frame: shot.moment.now.id, bounds: view.bounds, height: 'surface' as const, signal };
    if ((await source.load(request)) !== 'ready') return false;
    await Promise.all([source.loadHeights(STACK, signal), source.warmTerrain(signal)]);
    return true;
  };
  const layer = (id: LayerId): Promise<FieldMosaic | null> => door.layer(id, look, signal, hold);
  const [rain, thermal, gust, cloud, cover, lowCover, tops, hasWinds] = await Promise.all([
    layer('precip-rate'),
    layer('thermal-velocity'),
    layer('wind-gust-10m'),
    layer('surface-lcl-msl'),
    layer('cloud-cover-total'),
    layer('cloud-cover-low'),
    door.lift(look, signal, hold),
    loadWinds()
  ]);
  /* without winds there is nothing to judge */
  if (!hasWinds) return blank('failed');
  const read = (mosaic: FieldMosaic | null): Reader => (mosaic ? numbers(mosaic, native) : NOTHING);
  const share = (mosaic: FieldMosaic | null): Reader => changed(read(mosaic), percent => percent / 100);
  return {
    key: view.key,
    read: {
      ground: (lat, lon) => source.groundAt(lat, lon),
      ten: windReader(source, 'surface'),
      stack: STACK.map(height => [height, windReader(source, height)] as const),
      gust: read(gust),
      rain: read(rain),
      storm: rain ? bits(rain, native, PRECIP_STORM_MASK, PRECIP_STORM_SHIFT) : NOTHING,
      cover: share(cover),
      lowCover: share(lowCover),
      velocity: read(thermal),
      top: tops ? liftTops(tops, fine) : NOTHING,
      isNone: tops ? noneIn(tops, tops.mslFlags, fine) : () => false,
      base: read(cloud),
      tier: cloud ? bits(cloud, native, CLOUD_TIER_MASK, CLOUD_TIER_SHIFT) : NOTHING
    }
  };
}

/** What is asked: the hour at `places` of a box, out of one run. */
interface HoursQuestion {
  readonly box: Box;
  readonly shot: Shot;
  readonly places: readonly Standing[];
  /** Out of the finest tiles, however wide the box is. */
  readonly isFine: boolean;
  /** Asks the same once more: under a newer run it is another question. */
  readonly again: () => unknown;
}
export function createHours(door: Door, checks: Checks) {
  /* the same hour for the same tiles and checks, so a mark keeps its judgement between two draws */
  const once = createOnce();
  const readerOf = ({ read }: Loaded, of: ReturnType<Checks>['of']) => {
    const made = new Map<string, Hour | null | undefined>();
    const make = (place: Standing, ms: number): Hour | null | undefined => {
      const hour = hourAt(read, { at: ms, hour: door.hourOf(place, ms) }, place);
      if (!hour) return null;
      const checked = of(place);
      return checked === undefined ? undefined : withChecks(hour, checked);
    };
    return (place: Standing, ms: number): Hour | null | undefined => {
      const key = `${ms},${place.lat},${place.lon},${place.alt},${place.flat}`;
      if (!made.has(key)) made.set(key, make(place, ms));
      return made.get(key);
    };
  };
  return ({ box, shot, places, isFine, again }: HoursQuestion): Reading<HourAt> => {
    const { build } = shot.run;
    if (!nativeGrid(build) || !fineGrid(build)) return blank('failed');
    const view = viewOf(box);
    const look = { shot, view: isFine ? { ...view, metresPerPixel: 1 } : view };
    const { of, since } = checks(shot, places);
    const answer = door.ask<Loaded>({
      kind: 'hours',
      about: `${shot.name}|${isFine}`,
      view,
      load: (signal, hold) => loadReaders(door, look, signal, hold),
      most: 10,
      again
    });
    /* what lies outside of a view that stands in for this one */
    const beyond = lackOf(answer)?.state === 'loading' ? undefined : null;
    return mapReading(answer, loaded => {
      const at = once(loaded, since, () => readerOf(loaded, of));
      return place => {
        const hour = at(place, shot.at);
        return hour === null && loaded.key !== view.key ? beyond : hour;
      };
    });
  };
}
