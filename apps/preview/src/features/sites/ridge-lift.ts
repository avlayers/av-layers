import { FIT_OFF, launchFit } from './launch-fit';
import type { Site } from './site-catalog';

interface Wind { readonly mps: number; readonly fromDeg: number }
const SOAR_KMH = [12, 18] as const, FACE_DEG = 40;
const angle = (a: number, b: number) => Math.abs(((a - b) % 360 + 540) % 360 - 180);

/**
 * Whether a coastal ridge launch is soarable on the model's 10 m wind: 12–18 km/h within 40° of a face it lists
 * (`Site.faces`), the gust and wind aloft read, and the launch not off. The ridge gate (#332) scored
 * exactly this on station wind.
 */
export function soarable(site: Pick<Site, 'wind' | 'windEstimated' | 'faces'>, ground: Wind, aloft: Wind | null, gustKmh: number | null): boolean {
  const kmh = ground.mps * 3.6;
  return !!site.faces && !!aloft && gustKmh !== null && kmh >= SOAR_KMH[0] && kmh <= SOAR_KMH[1]
    && site.faces.some(face => angle(ground.fromDeg, face) <= FACE_DEG) && launchFit(site, ground, aloft, gustKmh) !== FIT_OFF;
}

/** The ridge gate passed ICON-EU on its shortest lead (season 2, 2025-12 → 2026-11), so the tier shows for its first 12 h only. */
export const soarShown = (model: string, leadMs: number): boolean => model === 'icon-eu' && leadMs <= 12 * 3_600_000;
