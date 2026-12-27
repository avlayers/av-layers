/**
 * The Windgram's colours for a point's values, so the card, the reticle and the hover readout read like its
 * inspection tile: wind by the barb speed tiers, climb by the Windgram's net-climb bands. Each comes with the ink
 * that reads on it.
 */
import { climbBandForNet, KNOTS_PER_MPS, WIND_SPEED_KNOT_THRESHOLDS, windBarbSpeedColor } from '@av/contracts/units';

export interface Swatch { readonly bg: string; readonly ink: string }

/** Red hazard fill swatch shared by `WindRose` and `PointWindRibbon`. */
export const HAZARD_SWATCH: Swatch = { bg: 'var(--av-hazard-fill)', ink: '#ffffff' };
/** Yellow caution fill swatch for cross-threshold launch gusts (`>= 30 km/h`) below the 17.5 kt wind-barb yellow tier. */
const CAUTION_SWATCH: Swatch = { bg: '#fde047', ink: '#0f172a' };

const lin = (v: number) => { const c = v / 255; return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4; };
export const rgbInk = (r: number, g: number, b: number): string =>
  0.2126 * lin(r) + 0.7152 * lin(g) + 0.0722 * lin(b) > 0.1985 ? '#0f172a' : '#ffffff';

const ink = (hex: string): string => {
  const n = parseInt(hex.slice(1), 16);
  return rgbInk(n >> 16, (n >> 8) & 255, n & 255);
};

export const windSwatch = (speedMps: number | null): Swatch | null => {
  if (speedMps === null || !Number.isFinite(speedMps)) return null;
  const bg = windBarbSpeedColor(speedMps * KNOTS_PER_MPS);
  return { bg, ink: ink(bg) };
};

/** Floors the gust swatch to yellow caution once raw launch gust reaches `cautionKmh` (`GUST_CROSS_KMH`, 30 km/h). */
export const gustSwatch = (speedMps: number | null, launchGustKmh: number | null | undefined, cautionKmh: number): Swatch | null => {
  const base = windSwatch(speedMps);
  if (!base || speedMps === null || launchGustKmh == null || launchGustKmh < cautionKmh) return base;
  return speedMps * KNOTS_PER_MPS < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt ? CAUTION_SWATCH : base;
};

/** Stroke/fill stop colour for wind spline curves, aligned with `WIND_SPEED_KNOT_THRESHOLDS` (neutral slate for the white 12.5–17.5 kt tier). */
export const windCurveColor = (speedMps: number | null, hazard: boolean, caution = false): string => {
  if (speedMps === null || !Number.isFinite(speedMps)) return 'var(--av-border)';
  if (hazard) return 'var(--av-hazard)';
  const kt = speedMps * KNOTS_PER_MPS;
  if (caution && kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return '#eab308';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt) return '#22c55e';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return 'var(--av-text-muted)';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return '#eab308';
  if (kt < WIND_SPEED_KNOT_THRESHOLDS.redMaxKt) return '#ef4444';
  return '#d946ef';
};

/** A net climb's colour: the Windgram's band for it; none at or below zero. */
export const climbSwatch = (netClimbMps: number | null): Swatch | null => {
  const band = climbBandForNet(netClimbMps);
  return band ? { bg: band.color, ink: ink(band.color) } : null;
};

/** A value on its swatch, as markup for the imperative reticle and readout. */
export const swatchHtml = (text: string, swatch: Swatch | null): string =>
  swatch ? `<span class="tier-pill" style="--swatch-bg:${swatch.bg};--swatch-ink:${swatch.ink}">${text}</span>` : `<span class="tier-pill">${text}</span>`;
