import type { UnitSystem } from '@av/client';
import type { SliceShelf } from './airspace-slice';

export type AirspaceScaleId = '10k' | 'fl180' | 'fl250';

interface AirspaceScalePreset {
  readonly id: AirspaceScaleId;
  readonly label: string;
  readonly ceilingM: number;
}

/** Fixed altitude caps: 10,000 ft, FL180 (5,500 m MSL default), FL250 (7,620 m MSL). */
export const SCALE_PRESETS: readonly AirspaceScalePreset[] = [
  { id: '10k', label: '10k', ceilingM: 3048 },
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
  let max = centerM != null && Number.isFinite(centerM) ? centerM : -Infinity;
  if (groundM) {
    for (let i = 0; i < groundM.length; i++) {
      const m = groundM[i]!;
      if (Number.isFinite(m) && m > max) max = m;
    }
  }
  return Number.isFinite(max) ? max : null;
}

const CARDINALS = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'] as const;

export function normalizeAzimuth(deg: number): number {
  return ((Math.round(deg) % 360) + 360) % 360;
}

/** Left/right cardinal ends and 3-digit degree readout for a slice azimuth (0 = S→N, 90 = W→E). */
export function azimuthAxisLabels(deg: number): { readonly left: string; readonly right: string; readonly label: string } {
  const norm = normalizeAzimuth(deg);
  const idx = Math.round(norm / 45) % 8;
  return {
    left: CARDINALS[(idx + 4) % 8]!,
    right: CARDINALS[idx]!,
    label: `${String(norm).padStart(3, '0')}°`
  };
}

/** Lateral distance readout in the active unit system. */
export function formatLateralDist(metres: number, units: UnitSystem): string {
  const m = Math.max(0, metres);
  if (units === 'imperial') {
    if (m === 0) return '0 mi';
    const mi = m / 1609.344;
    if (mi < 0.1) return '<0.1 mi';
    return `${mi.toFixed(mi >= 10 ? 0 : 1)} mi`;
  }
  if (m === 0) return '0 km';
  const km = m / 1000;
  if (km < 0.1) return '<0.1 km';
  return `${km.toFixed(km >= 10 ? 0 : 1)} km`;
}

/** 1-line cockpit strip for a selected shelf: `[Class] Name · Floor–Ceiling · Lateral dist`. */
export function formatShelfStrip(shelf: SliceShelf, units: UnitSystem): string {
  const equip = shelf.equipment && !shelf.shortName.includes(shelf.equipment) ? `${shelf.equipment} ` : '';
  const head = shelf.cls ? `[${shelf.cls}] ${equip}${shelf.shortName}` : `${equip}${shelf.shortName}`;
  return `${head} · ${shelf.limitsText} · ${formatLateralDist(shelf.lateralDistM, units)}`;
}

/** Altitude grid ticks up to `ceilingM` in the active unit system. */
export function altitudeTicks(scale: AirspaceScaleId, units: UnitSystem): readonly { readonly m: number; readonly label: string }[] {
  const ceilingM = scaleCeilingM(scale);
  if (units === 'imperial') {
    const stepFt = scale === '10k' ? 2000 : 5000;
    const maxFt = Math.round(ceilingM / 0.3048);
    const out: { m: number; label: string }[] = [{ m: 0, label: '0' }];
    for (let ft = stepFt; ft < maxFt - 500; ft += stepFt) {
      out.push({ m: ft * 0.3048, label: `${ft / 1000}k` });
    }
    out.push({ m: ceilingM, label: scale === '10k' ? '10k ft' : scale === 'fl180' ? 'FL180' : 'FL250' });
    return out;
  }
  const stepM = scale === '10k' ? 1000 : scale === 'fl180' ? 1000 : 2000;
  const out: { m: number; label: string }[] = [{ m: 0, label: '0' }];
  for (let m = stepM; m < ceilingM - 400; m += stepM) {
    out.push({ m, label: `${m / 1000} km` });
  }
  out.push({ m: ceilingM, label: scale === '10k' ? '3.0 km' : scale === 'fl180' ? 'FL180' : 'FL250' });
  return out;
}
