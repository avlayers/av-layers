import { climbBand, KNOTS_PER_MPS, windBarbSpeedColor } from '@av/contracts/units';

/**
 * The Windgram's colours for a point's values, so the card, the reticle and the hover readout read like its
 * inspection tile: wind by the barb speed tiers, climb by the Windgram's climb bands. Each comes with the ink
 * that reads on it.
 */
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

/** Climb's colour from the Windgram's bands; none under 0.05 m/s, which the Windgram's tile shows as no climb. */
export const climbSwatch = (climbMps: number | null): Swatch | null => {
  const band = climbMps !== null && climbMps >= 0.05 ? climbBand(climbMps) : null;
  return band ? { bg: band.color, ink: ink(band.color) } : null;
};

/** A value on its swatch, as markup for the imperative reticle and readout. */
export const swatchHtml = (text: string, swatch: Swatch | null): string =>
  swatch ? `<span class="tier-pill" style="background:${swatch.bg};color:${swatch.ink}">${text}</span>` : `<span class="tier-pill">${text}</span>`;
