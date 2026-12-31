/** Minimal XC reach gradient, status, and hover readout formatting without loading tile drawing code. */
import { baseUnitSystem, type DisplayUnits, type PinnedBuild } from '@av/client';
import { XC_MIN_KM } from '@av/contracts/layers';
import { XC_MAX_KM } from '@av/contracts/xc-polars';
import { compassPoint, METRES_PER_MILE } from '@av/contracts/units';
import type { XcShapeMode } from '@av/contracts/xc-route';
import { rgba } from '../../layers/bands';
import type { RgbaStop } from '../../themes/theme';
import { rgbInk, swatchHtml } from '../point/tier-colours';

export { XC_MIN_KM };
const XC_TOP_KM = 220;

/** Luminous WCAG-compliant distance ramp (teal -> cyan -> sky -> lavender -> rose -> gold). */
const XC_STOPS: readonly RgbaStop[] = [
  { at: 0, r: 45, g: 212, b: 191, a: 0 },
  { at: XC_MIN_KM, r: 45, g: 212, b: 191, a: 0 },
  { at: 18, r: 45, g: 212, b: 191, a: 162 },
  { at: 35, r: 34, g: 211, b: 238, a: 186 },
  { at: 65, r: 96, g: 165, b: 250, a: 204 },
  { at: 105, r: 192, g: 132, b: 252, a: 216 },
  { at: 155, r: 244, g: 114, b: 182, a: 226 },
  { at: XC_TOP_KM, r: 250, g: 204, b: 21, a: 238 }
];

export const xcGradient = `linear-gradient(90deg, ${XC_STOPS.slice(2).map(s => rgba([s.r, s.g, s.b, s.a])).join(', ')})`;

export function sampleXcRgba(km: number): [number, number, number, number] {
  if (!Number.isFinite(km) || km < XC_MIN_KM) return [0, 0, 0, 0];
  if (km >= XC_TOP_KM) {
    const top = XC_STOPS.at(-1)!;
    return [top.r, top.g, top.b, top.a];
  }
  for (let i = 1; i < XC_STOPS.length - 1; i++) {
    const a = XC_STOPS[i]!, b = XC_STOPS[i + 1]!;
    if (km <= b.at) {
      const t = b.at > a.at ? (km - a.at) / (b.at - a.at) : 0;
      return [
        Math.round(a.r + (b.r - a.r) * t),
        Math.round(a.g + (b.g - a.g) * t),
        Math.round(a.b + (b.b - a.b) * t),
        Math.round(a.a + (b.a - a.a) * t)
      ];
    }
  }
  return [0, 0, 0, 0];
}

export type XcFailureState = false | 'not-ready' | 'failed' | 'coarse' | 'offline';

export function xcStatusFor(active: boolean, failure?: XcFailureState | boolean): string | null {
  if (!active || !failure) return null;
  if (failure === 'not-ready') return 'Preparing XC for this run';
  if (failure === 'coarse') return 'Showing coarse XC overview';
  if (failure === 'offline') return 'Offline: XC reach unavailable';
  return 'XC reach didn\'t load';
}

export interface XcReading {
  readonly build: PinnedBuild;
  readonly frame: string;
  readonly layer: 'xc-distance';
  readonly km: number | null;
  readonly bearingDeg: number | null;
  readonly shape: XcShapeMode;
  readonly status: 'valid' | 'water' | 'hazard' | 'unavailable' | 'outside';
  readonly approximate?: boolean;
  readonly peakTimeLabel?: string | null;
}

export interface XcDisplay {
  readonly build: PinnedBuild;
  readonly frame: string;
  read(lat: number, lon: number): XcReading | null;
}

export function xcHtml(reading: XcReading, units: DisplayUnits): string {
  if (reading.status === 'outside') return '<span>outside coverage</span>';
  if (reading.status === 'unavailable') return '<span>unavailable</span>';
  if (reading.status === 'water') return '<span>0</span>';
  if (reading.status === 'hazard') return '<span class="readout-hazard" data-hatch=""></span>';
  const km = reading.km ?? 0;
  if (km < 1) return '<span>0</span>';
  const imperial = baseUnitSystem(units) === 'imperial';
  const num = imperial ? Math.round((km * 1000) / METRES_PER_MILE) : Math.round(km);
  const unit = imperial ? 'mi' : 'km';
  const prefix = reading.shape === 'triangle' ? 'Δ ' : '';
  const approx = reading.approximate ? '≈' : '';
  const dir = reading.shape === 'open' && reading.bearingDeg !== null && km >= XC_MIN_KM ? ` ${compassPoint(reading.bearingDeg)}` : '';
  const peak = reading.peakTimeLabel ? ` · ${reading.peakTimeLabel}` : '';
  const [r, g, b] = sampleXcRgba(Math.max(XC_MIN_KM + 5, km));
  return swatchHtml(`${prefix}${approx}${num}${Math.round(km) >= XC_MAX_KM ? '+' : ''} ${unit}${dir}${peak}`, { bg: `rgb(${r}, ${g}, ${b})`, ink: rgbInk(r, g, b) });
}
