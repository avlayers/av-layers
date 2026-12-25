/** Ridge lift: the same values as in v1, without its hatching. Method and validation: docs/research/ridge-lift.md. */
import {
  STABLE_MASK,
  STABLE_NONE,
  STABLE_SHIFT,
  STABLE_SLIGHT,
  STABLE_STRONG,
  STABLE_UNKNOWN
} from '@av/contracts/wind-data';
import { HARD_LIMITS, isDark, latLon, type Box } from '@av/pilot';
import type { Choice, Field } from '../../../feed.ts';
import { blank, lackOf, missing, ready, unserved, worstLack, type Blank, type Reading } from '../../../reading.ts';
import { nativeGrid } from '../../cells.ts';
import type { Hold } from '../retained.ts';
import type { MapSource, MapView } from '../source.ts';
import { bits, NOTHING, numbers } from '../tiles.ts';
import { between, LAUNCH_AGL, windReader, type Wind } from '../winds.ts';
import type { FaceAt } from './faces.ts';
import type { Face } from './tile.ts';

/** The slopes are calculated for the wind 50 m above the ground, interpolated on a logarithmic scale between 10 m and 100 m. */
const AT_50M = Math.log(5) / Math.log(10);
/** Least height of a hill with ridge lift, m. */
const MIN_RELIEF = 30;
/** Updraft per m/s of wind. Below the first value it is noise. Above the second one the flow separates and the lift is not known. */
const MIN_SLOPE = 0.18;
const MAX_SLOPE = 0.85;
/** Sink rate in straight flight close to the least sink, m/s. */
const SINK = 1;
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
  /** The stability class of the API (`STABLE_…`). */
  readonly stability: number;
}
/** Climb rate of a glider at a slope, m/s: 0 if there is no lift, null if it is not known. @internal */
export function climbOn(face: Face, { wind, gust, stability }: SlopeAir): number | null {
  const speed = Math.hypot(...wind);
  if (face.relief < MIN_RELIEF || speed >= HARD_LIMITS.wind) return 0;
  if (gust === null) return null;
  if (gust >= HARD_LIMITS.gust || speed <= BLOCKED_UP_TO[stability]!) return 0;
  if (Math.hypot(face.east, face.north) > MAX_SLOPE) return null;
  const rise = wind[0] * face.east + wind[1] * face.north;
  return rise <= MIN_SLOPE * speed ? 0 : Math.max(0, rise * Math.exp(-face.steep) - SINK);
}

type AirAt = (lat: number, lon: number) => SlopeAir | null;
async function loadAir(maps: MapSource, mapView: MapView, signal: AbortSignal, hold: Hold): Promise<AirAt | Blank> {
  const { frame, view } = mapView;
  const { build } = frame.run;
  const source = maps.wind(hold);
  const loadWinds = async (): Promise<boolean> => {
    const request = { build, frame: frame.moment.now.id, bounds: view.bounds, height: 'surface' as const, signal };
    if ((await source.load(request)) !== 'ready') return false;
    await source.loadHeights([LAUNCH_AGL], signal);
    return true;
  };
  const [gusts, base, hasWinds] = await Promise.all([
    maps.layer('wind-gust-10m', mapView, signal, hold),
    maps.layer('surface-lcl-msl', mapView, signal, hold),
    loadWinds()
  ]);
  const grid = nativeGrid(build);
  if (!hasWinds || !grid) return blank('failed');
  if (!gusts) return unserved('layer');
  const gust = numbers(gusts, grid);
  const stability = base ? bits(base, grid, STABLE_MASK, STABLE_SHIFT) : NOTHING;
  const [low, high] = [windReader(source, 'surface'), windReader(source, LAUNCH_AGL)];
  return (lat, lon) => {
    const [a, b] = [low(lat, lon), high(lat, lon)];
    if (!a || !b) return null;
    return { wind: between(a, b, AT_50M), gust: gust(lat, lon), stability: stability(lat, lon) ?? STABLE_UNKNOWN };
  };
}

export function ridgeAt(
  maps: MapSource,
  facesOver: (box: Box) => Reading<FaceAt>,
  ms: number,
  box: Box,
  choice: Choice
): Reading<Field> {
  const seen = maps.viewAt(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { frame, view } = seen.value;
  const faces = facesOver(box);
  const air = maps.read<AirAt>({
    kind: 'ridge',
    key: frame.name,
    view,
    load: (signal, hold) => loadAir(maps, seen.value, signal, hold),
    max: 6,
    repeat: () => ridgeAt(maps, facesOver, ms, box, choice)
  });
  if (faces.state !== 'ready' || air.state !== 'ready') return missing(faces, air)!;
  const isNight = isDark(view.middle, frame.at);
  const at: Field['at'] = (x, y) => {
    const face = faces.value(x, y);
    if (isNight || face === 'flat') return 0;
    const { lat, lon } = latLon([x, y]);
    const meets = face && air.value(lat, lon);
    return face && meets ? climbOn(face, meets) : null;
  };
  return ready({ at }, worstLack([lackOf(faces), lackOf(air)]));
}
