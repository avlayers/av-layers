import { launchOff } from './launch-fit';
import type { RidgeTerrain } from './ridge-terrain';
import type { Site } from './site-catalog';

/** A wind as the map holds it: speed and the bearing it blows from. */
interface Wind { readonly mps: number; readonly fromDeg: number }

/**
 * 10 m wind (km/h) a coastal ridge soars in, and how far off a face it may blow: tuned on the 2024-25 season against
 * airport and tide-gauge wind at eight cliff launches (plan c2-ridge-plan-v5; gate in scripts/ridge-validate.ts).
 */
const SOAR_KMH = [12, 18] as const, FACE_DEG = 40;

const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

/**
 * Whether `terrain`'s ridge soars this hour: the 10 m wind blows onto a face in the soaring range, launch fit's gust
 * and wind aloft are read, and launch fit does not call the launch off (strong, gusty, rough aloft, lee or tailwind).
 */
export function soarable(site: Pick<Site, 'wind' | 'windEstimated'>, terrain: RidgeTerrain, ground: Wind, aloft: Wind | null, gustKmh: number | null): boolean {
  const kmh = ground.mps * 3.6;
  return !!aloft && gustKmh !== null && kmh >= SOAR_KMH[0] && kmh <= SOAR_KMH[1]
    && terrain.faces.some(face => angle(ground.fromDeg, face.alphaDeg) <= FACE_DEG) && !launchOff(site, ground, aloft, gustKmh);
}
