/** Lift along the slopes that face the wind: what the old app draws, without its hatches. Method and checks: docs/research/ridge-lift.md. */
import {
  STABLE_MASK,
  STABLE_NONE,
  STABLE_SHIFT,
  STABLE_SLIGHT,
  STABLE_STRONG,
  STABLE_UNKNOWN
} from '@av/contracts/wind-data';
import { isDark, latLon, MOST, type Box } from '@av/pilot';
import type { Choice, Field } from '../../../feed.ts';
import { blank, lackOf, missing, ready, unserved, worstLack, type Blank, type Reading } from '../../../reading.ts';
import { nativeGrid } from '../../cells.ts';
import type { Door, Look } from '../door.ts';
import type { Hold } from '../hold.ts';
import { bits, NOTHING, numbers } from '../tiles.ts';
import { between, LAUNCH_AGL, windReader, type Wind } from '../winds.ts';
import type { FaceAt } from './faces.ts';
import type { Face } from './tile.ts';

/** The faces are made for the wind 50 m up, between the 10 m and the 100 m wind on a logarithmic scale. */
const AT_50M = Math.log(5) / Math.log(10);
/** Around lower hills than this there is no lift, m. */
const LEAST_RELIEF = 30;
/** Rising air for each m/s of wind: up to the first it is trees and noise, and over the second the flow breaks and nobody knows. */
const GENTLE = 0.18;
const CLIFF = 0.85;
/** Straight flight close to the slowest sink, m/s. */
const SINK = 1;
/** Stable air flows round a hill and not over it, up to these winds, m/s. */
const HELD_DOWN: Readonly<Record<number, number>> = {
  [STABLE_UNKNOWN]: -1,
  [STABLE_NONE]: -1,
  [STABLE_SLIGHT]: 5.7,
  [STABLE_STRONG]: 8.1
};

/** The air that meets a slope: the wind 50 m up, the gusts near the ground, and how stable it is. */
interface SlopeAir {
  readonly wind: Wind;
  readonly gust: number | null;
  /** The class the server gives it (`STABLE_…`). */
  readonly stability: number;
}
/** What a glider climbs on a face, m/s: 0 where nobody can, null where nobody knows. @internal */
export function climbOn(face: Face, { wind, gust, stability }: SlopeAir): number | null {
  const speed = Math.hypot(...wind);
  if (face.relief < LEAST_RELIEF || speed >= MOST.wind) return 0;
  if (gust === null) return null;
  if (gust >= MOST.gust || speed <= HELD_DOWN[stability]!) return 0;
  if (Math.hypot(face.east, face.north) > CLIFF) return null;
  const rise = wind[0] * face.east + wind[1] * face.north;
  return rise <= GENTLE * speed ? 0 : Math.max(0, rise * Math.exp(-face.steep) - SINK);
}

type AirAt = (lat: number, lon: number) => SlopeAir | null;
async function loadAir(door: Door, look: Look, signal: AbortSignal, hold: Hold): Promise<AirAt | Blank> {
  const { shot, view } = look;
  const { build } = shot.run;
  const source = door.wind(hold);
  const loadWinds = async (): Promise<boolean> => {
    const request = { build, frame: shot.moment.now.id, bounds: view.bounds, height: 'surface' as const, signal };
    if ((await source.load(request)) !== 'ready') return false;
    await source.loadHeights([LAUNCH_AGL], signal);
    return true;
  };
  const [gusts, base, hasWinds] = await Promise.all([
    door.layer('wind-gust-10m', look, signal, hold),
    door.layer('surface-lcl-msl', look, signal, hold),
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
  door: Door,
  facesOver: (box: Box) => Reading<FaceAt>,
  ms: number,
  box: Box,
  choice: Choice
): Reading<Field> {
  const seen = door.look(box, ms, choice);
  if (seen.state !== 'ready') return seen;
  const { shot, view } = seen.value;
  const faces = facesOver(box);
  const air = door.ask<AirAt>({
    kind: 'ridge',
    about: shot.name,
    view,
    load: (signal, hold) => loadAir(door, seen.value, signal, hold),
    most: 6,
    again: () => ridgeAt(door, facesOver, ms, box, choice)
  });
  if (faces.state !== 'ready' || air.state !== 'ready') return missing(faces, air)!;
  const isNight = isDark(view.middle, shot.at);
  const at: Field['at'] = (x, y) => {
    const face = faces.value(x, y);
    if (isNight || face === 'flat') return 0;
    const { lat, lon } = latLon([x, y]);
    const meets = face && air.value(lat, lon);
    return face && meets ? climbOn(face, meets) : null;
  };
  return ready({ at }, worstLack([lackOf(faces), lackOf(air)]));
}
