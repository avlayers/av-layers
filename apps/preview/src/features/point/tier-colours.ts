/**
 * The Windgram's colours for a point's values, so the card, the reticle and the hover readout read like its
 * inspection tile: wind by the barb speed tiers, climb by the Windgram's net-climb bands. Each comes with the ink
 * that reads on it.
 */
import { KNOTS_PER_MPS, updraftClimbBand, windBarbSpeedColor } from '@av/contracts/units';

export interface Swatch { readonly bg: string; readonly ink: string }

const ink = (hex: string): string => {
  const [r, g, b] = [1, 3, 5].map(i => parseInt(hex.slice(i, i + 2), 16) / 255).map(c => c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b! > 0.22 ? '#0f172a' : '#ffffff';
};

export const windSwatch = (speedMps: number | null): Swatch | null => {
  if (speedMps === null || !Number.isFinite(speedMps)) return null;
  const bg = windBarbSpeedColor(speedMps * KNOTS_PER_MPS);
  return { bg, ink: ink(bg) };
};

/** The Climb Field's colour: the Windgram's band for the peak net climb it draws from that w*; none when below zero. */
export const climbSwatch = (thermalVelocityMps: number | null): Swatch | null => {
  const band = updraftClimbBand(thermalVelocityMps);
  return band ? { bg: band.color, ink: ink(band.color) } : null;
};

/** A value on its swatch, as markup for the imperative reticle and readout. */
export const swatchHtml = (text: string, swatch: Swatch | null): string =>
  swatch ? `<span class="tier-pill" style="--swatch-bg:${swatch.bg};--swatch-ink:${swatch.ink}">${text}</span>` : `<span class="tier-pill">${text}</span>`;
