import { octant } from '@av/contracts/weather';
import { baseUnitSystem, type DisplayUnits } from '@av/client';
import { METRES_PER_FOOT, METRES_PER_MILE } from '@av/contracts/units';
import type { SliceShelf } from './airspace-slice';

export type AirspaceScaleId = '10k' | 'fl180' | 'fl250';

interface AirspaceScalePreset {
  readonly id: AirspaceScaleId;
  readonly label: string;
  readonly ceilingM: number;
}

/** Fixed altitude caps: 10,000 ft, FL180 (5,500 m MSL default), FL250 (7,620 m MSL). */
export const SCALE_PRESETS: readonly AirspaceScalePreset[] = [
  { id: '10k', label: '10k ft', ceilingM: 3048 },
  { id: 'fl180', label: 'FL180', ceilingM: 5500 },
  { id: 'fl250', label: 'FL250', ceilingM: 7620 }
];

const HIGH_TERRAIN_THRESHOLD_M = 3000;

/** Default vertical scale: FL250 when terrain exceeds 3,000 m MSL, otherwise FL180. */
export function defaultAirspaceScale(terrainM: number | null | undefined): AirspaceScaleId {
  return terrainM != null && Number.isFinite(terrainM) && terrainM > HIGH_TERRAIN_THRESHOLD_M ? 'fl250' : 'fl180';
}

export function scaleCeilingM(id: AirspaceScaleId): number {
  return (SCALE_PRESETS.find(preset => preset.id === id) ?? SCALE_PRESETS[1]!).ceilingM;
}

/** Highest finite elevation across `groundM` and `centerM`, or null if none is known. */
export function terrainMaxM(groundM: ArrayLike<number> | null | undefined, centerM?: number | null): number | null {
  return terrainExtremeM(groundM, centerM, 1);
}

/** Lowest finite elevation across `groundM` and `centerM`, or null if none is known. */
export function terrainMinM(groundM: ArrayLike<number> | null | undefined, centerM?: number | null): number | null {
  return terrainExtremeM(groundM, centerM, -1);
}

function terrainExtremeM(groundM: ArrayLike<number> | null | undefined, centerM: number | null | undefined, sign: 1 | -1): number | null {
  let best = centerM != null && Number.isFinite(centerM) ? centerM * sign : -Infinity;
  if (groundM) {
    for (let i = 0; i < groundM.length; i++) {
      const m = groundM[i]! * sign;
      if (Number.isFinite(m) && m > best) best = m;
    }
  }
  return Number.isFinite(best) ? best * sign : null;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function normalizeAzimuth(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** Left/right cardinal ends and 3-digit degree readout for a slice azimuth (0 = S→N, 90 = W→E). */
export function azimuthAxisLabels(deg: number): { readonly left: string; readonly right: string; readonly label: string } {
  const norm = normalizeAzimuth(deg);
  const idx = octant(norm);
  return {
    left: CARDINALS[(idx + CARDINALS.length / 2) % CARDINALS.length]!,
    right: CARDINALS[idx]!,
    label: `${String(norm).padStart(3, '0')}°`
  };
}

/** Lateral distance readout in the active unit system. */
export function formatLateralDist(metres: number, units: DisplayUnits): string {
  const m = Math.max(0, metres);
  if (baseUnitSystem(units) === 'imperial') {
    if (m === 0) return '0 mi';
    const mi = m / METRES_PER_MILE;
    if (mi < 0.1) return '<0.1 mi';
    return `${mi.toFixed(mi >= 10 ? 0 : 1)} mi`;
  }
  if (m === 0) return '0 km';
  const km = m / 1000;
  if (km < 0.1) return '<0.1 km';
  return `${km.toFixed(km >= 10 ? 0 : 1)} km`;
}

/** Selected shelf: `[Class] Name · Floor–Ceiling · Lateral dist`. */
export function formatShelfStrip(shelf: SliceShelf, units: DisplayUnits): string {
  const equip = shelf.equipment && !shelf.shortName.includes(shelf.equipment) ? `${shelf.equipment} ` : '';
  const head = shelf.cls ? `[${shelf.cls}] ${equip}${shelf.shortName}` : `${equip}${shelf.shortName}`;
  const distance = formatLateralDist(shelf.lateralDistM, units).replace(' ', '\u00a0');
  return `${head} · ${shelf.limitsText} · ${distance}`;
}

/** Tick step in the unit system's own unit (m or ft) and metres per that unit. */
function tickStep(scale: AirspaceScaleId, units: DisplayUnits): { readonly step: number; readonly unitM: number } {
  if (baseUnitSystem(units) === 'imperial') return { step: scale === '10k' ? 2000 : 5000, unitM: METRES_PER_FOOT };
  return { step: scale === 'fl250' ? 2000 : 1000, unitM: 1 };
}

/**
 * Chart bottom in metres MSL: the lowest known terrain rounded down to half a tick step, 0 at or below sea level
 * and while no terrain is known, and at least one tick step under the scale top.
 */
export function chartFloorM(scale: AirspaceScaleId, units: DisplayUnits, lowestM: number | null): number {
  if (lowestM === null || !(lowestM > 0)) return 0;
  const { step, unitM } = tickStep(scale, units), half = step / 2;
  const highest = scaleCeilingM(scale) / unitM - step;
  return Math.floor(Math.min(lowestM / unitM, highest) / half) * half * unitM;
}

/** Altitude grid ticks from `floorM` (from `chartFloorM`) up to the scale top in the active unit system. */
export function altitudeTicks(scale: AirspaceScaleId, units: DisplayUnits, floorM: number): readonly { readonly m: number; readonly label: string }[] {
  const imperial = baseUnitSystem(units) === 'imperial';
  const ceilingM = scaleCeilingM(scale), { step, unitM } = tickStep(scale, units);
  const label = (v: number) => (v === 0 ? '0' : imperial ? `${v / 1000}k` : `${v / 1000} km`);
  const lowest = Math.round(floorM / unitM), top = ceilingM / unitM, margin = imperial ? 500 : 400;
  const out: { m: number; label: string }[] = [{ m: floorM, label: label(lowest) }];
  for (let v = Math.floor(lowest / step) * step + step; v < top - margin; v += step) {
    out.push({ m: v * unitM, label: label(v) });
  }
  out.push({ m: ceilingM, label: scale === 'fl180' ? 'FL180' : scale === 'fl250' ? 'FL250' : imperial ? '10k ft' : '3.0 km' });
  return out;
}
