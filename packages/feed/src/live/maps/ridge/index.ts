/** Ridge lift by the rules of v1, without its hatching and its finer tiles. Method and validation: docs/research/ridge-lift.md. */
import {
  STABLE_MASK,
  STABLE_NONE,
  STABLE_SHIFT,
  STABLE_SLIGHT,
  STABLE_STRONG,
  STABLE_UNKNOWN
} from '@av/contracts/wind-data';
import { isDark, kmh, latLon, metresPerUnit, type Box } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { RIDGE, type Choice, type Field } from '../../../feed.ts';
import { blank, lackOf, missing, ready, unserved, worstLack, type Blank, type Reading } from '../../../reading.ts';
import type { Hold } from '../retained.ts';
import type { MapSource, MapView } from '../source.ts';
import { bits, numbers } from '../tiles.ts';
import { between, windReader, type Wind } from '../winds.ts';
import { FACE, LEE_WIND, shelterAt, UPWIND_M } from './shelter.ts';
import { pixelMetres, PIXELS, type Slopes, type SlopesOver } from './slopes.ts';
import type { Face } from './tile.ts';

/** The wind above a slope is interpolated on a logarithmic scale between 10 m and 100 m. */
const UPPER_M = 100;
const SHARE = Math.log(RIDGE.above / 10) / Math.log(UPPER_M / 10);
/** Wind and gusts from which the air at a slope is too turbulent for ridge lift, as in v1, m/s. */
const ROUGH = { wind: kmh(32), gust: kmh(42) };
/** Least height of a hill with ridge lift, m. */
const MIN_RELIEF = 30;
/** Updraft per m/s of wind above which the flow separates and the lift is not known. */
const CLIFF = 0.85;
/** The updraft at a face is the mean over this distance along the wind, m. */
const MEAN_M = 50;
/** Up to these winds stable air flows around a hill instead of over it, m/s. */
const BLOCKED_UP_TO: Readonly<Record<number, number>> = {
  [STABLE_UNKNOWN]: -1,
  [STABLE_NONE]: -1,
  [STABLE_SLIGHT]: 5.7,
  [STABLE_STRONG]: 8.1
};

/** The air at a slope: the wind 50 m above the ground, the gusts near the ground, and the stability. */
interface SlopeAir {
  readonly wind: Wind;
  readonly gust: number | null;
  /** The stability class of the API (`STABLE_…`); null in a gap of its tile. */
  readonly stability: number | null;
}
const updraft = ({ east, north }: Face, wind: Wind): number => wind[0] * east + wind[1] * north;
const isCliff = ({ east, north }: Face): boolean => Math.hypot(east, north) > CLIFF;
/** The mean updraft with the next pixel upwind on the same face. In light wind it counts less. */
function meanUpdraft(slopes: Slopes, x: number, y: number, wind: Wind, own: number): number {
  const speed = Math.hypot(...wind);
  const main = Math.max(...wind.map(Math.abs));
  const [across, down] = [-Math.round(wind[0] / main), Math.round(wind[1] / main)];
  const beside = slopes.at(x + across / PIXELS, y + down / PIXELS);
  if (!beside || beside === 'flat' || isCliff(beside)) return own;
  const before = updraft(beside, wind);
  if (before <= FACE * speed) return own;
  const distance = (pixelMetres(y) * (down * wind[1] - across * wind[0])) / speed;
  const change = 0.5 * Math.min(1, MEAN_M / distance) * (before - own);
  const max = own * (1 - LEE_WIND / speed);
  return own + clamp(change, -max, max);
}
/** Climb rate of a glider at a place, m/s: 0 if there is no lift, null on cliffs, undefined if inputs are missing. @internal */
export function climbAt(
  slopes: Slopes,
  x: number,
  y: number,
  { wind, gust, stability }: SlopeAir
): number | null | undefined {
  const face = slopes.at(x, y);
  if (!face) return undefined;
  if (face === 'flat') return 0;
  const speed = Math.hypot(...wind);
  if (face.relief < MIN_RELIEF || speed >= ROUGH.wind) return 0;
  if (gust === null) return undefined;
  if (gust >= ROUGH.gust || speed <= BLOCKED_UP_TO[stability ?? STABLE_NONE]!) return 0;
  const own = updraft(face, wind);
  /* the mean is less than twice as much */
  if (2 * own <= RIDGE.sink) return 0;
  const shelter = shelterAt(slopes, x, y, wind);
  if (shelter === 'lee') return 0;
  const canBeBlocked = stability === null && speed <= BLOCKED_UP_TO[STABLE_STRONG]!;
  if (canBeBlocked || shelter === 'unknown') return undefined;
  if (isCliff(face)) return null;
  const isFace = own > FACE * speed;
  if (!isFace && shelter !== 'face') return 0;
  const mean = isFace && shelter === 'face' ? meanUpdraft(slopes, x, y, wind, own) : own;
  return Math.max(0, mean * Math.exp(-face.steep) - RIDGE.sink);
}

type AirAt = (lat: number, lon: number) => SlopeAir | null;
async function loadAir(maps: MapSource, mapView: MapView, signal: AbortSignal, hold: Hold): Promise<AirAt | Blank> {
  const [gusts, base, winds] = await Promise.all([
    maps.layer('wind-gust-10m', mapView, signal, hold),
    maps.layer('surface-lcl-msl', mapView, signal, hold),
    maps.surfaceWinds(mapView, { heights: [UPPER_M] }, signal, hold)
  ]);
  if (!winds) return blank('failed');
  if (!gusts) return unserved('layer');
  const gust = numbers(gusts);
  /* a run without the layer has no stability at all, which is a class of its own */
  const stability = base ? bits(base, STABLE_MASK, STABLE_SHIFT) : (): number => STABLE_UNKNOWN;
  const [low, high] = [windReader(winds, 'surface'), windReader(winds, UPPER_M)];
  return (lat, lon) => {
    const [a, b] = [low(lat, lon), high(lat, lon)];
    if (!a || !b) return null;
    return { wind: between(a, b, SHARE), gust: gust(lat, lon), stability: stability(lat, lon) };
  };
}

/** A box, and the ground upwind of it that can shelter its slopes. */
function withUpwind([x0, y0, x1, y1]: Box, air: AirAt): Box {
  const more = { west: 0, north: 0, east: 0, south: 0 };
  const reach = UPWIND_M / metresPerUnit((y0 + y1) / 2);
  for (const down of [0, 0.5, 1])
    for (const right of [0, 0.5, 1]) {
      const { lat, lon } = latLon([x0 + (x1 - x0) * right, y0 + (y1 - y0) * down]);
      const wind = air(lat, lon)?.wind;
      if (!wind || Math.hypot(...wind) < LEE_WIND) continue;
      more[wind[0] > 0 ? 'west' : 'east'] = reach;
      more[wind[1] > 0 ? 'south' : 'north'] = reach;
    }
  return [x0 - more.west, y0 - more.north, x1 + more.east, y1 + more.south];
}

export function ridgeAt(maps: MapSource, slopesOver: SlopesOver, ms: number, box: Box, choice: Choice): Reading<Field> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { frame, view } = seen.value;
  const inView = slopesOver(box);
  const air = maps.read<AirAt>({
    kind: 'ridge',
    frame,
    view,
    load: (signal, hold) => loadAir(maps, seen.value, signal, hold),
    max: 6,
    repeat: () => ridgeAt(maps, slopesOver, ms, box, choice)
  });
  if (inView.state !== 'ready' || air.state !== 'ready') return missing(inView, air)!;
  const upwind = slopesOver(withUpwind(box, air.value));
  if (upwind.state === 'loading') return upwind;
  /* a view with too many tiles upwind has gaps at that side */
  const slopes = upwind.state === 'ready' ? upwind : inView;
  const [x0, y0, x1, y1] = view.box;
  const dark = [
    isDark(latLon([x0, y0]), frame.at),
    isDark(latLon([x1, y0]), frame.at),
    isDark(latLon([x0, y1]), frame.at),
    isDark(latLon([x1, y1]), frame.at),
    isDark(view.middle, frame.at)
  ];
  const allDark = dark.every(Boolean);
  const allLit = dark.every(d => !d);
  const at: Field['at'] = (x, y) => {
    if (allDark || slopes.value.at(x, y) === 'flat') return 0;
    const place = latLon([x, y]);
    if (!allLit && isDark(place, frame.at)) return 0;
    const meets = air.value(place.lat, place.lon);
    return meets ? climbAt(slopes.value, x, y, meets) : undefined;
  };
  return ready({ at, from: frame.run }, worstLack([lackOf(slopes), lackOf(air)]));
}
