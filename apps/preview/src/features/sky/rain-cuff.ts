import type { PrecipField } from './precip-field';
import type { ChannelStyles } from '../../themes/theme';

const RAIN_CUFF_EDGE_MMH = 0.65;
/** Neutral slate-grey hatch colour for missing precipitation coverage, distinct from dry (`alpha = 0`) and wet cuff. */
const MISSING_LIGHT_RGB: readonly [number, number, number] = [116, 122, 130];
const MISSING_DARK_RGB: readonly [number, number, number] = [156, 164, 174];
const MISSING_LIGHT_HATCH_ALPHA = 72;
const MISSING_LIGHT_VEIL_ALPHA = 28;
const MISSING_DARK_HATCH_ALPHA = 76;
const MISSING_DARK_VEIL_ALPHA = 30;

/**
 * Computes #1 Asymmetric Inner Vignette Cuff RGBA image via a fast 2-pass Chamfer 3-4 distance transform.
 * Valid dry exterior pixels stay 100% transparent (`alpha = 0`), wet edge pixels bleed smoothly inward
 * from valid dry boundaries over `cuffCells` and fade to transparent in the interior, and missing cells
 * (`valid[i] === 0`) draw a neutral diagonal hatch distinct from both dry `0 mm/h` and wet cuffs.
 */
export function renderRainInnerVignetteRgba(
  field: PrecipField,
  styles: ChannelStyles,
  outData: Uint8ClampedArray
): boolean {
  const { cols, rows, mmh, valid, hasInvalid } = field;
  const n = cols * rows;
  if (outData.length < n * 4 || (!hasInvalid && field.maxMmh < RAIN_CUFF_EDGE_MMH)) {
    outData.fill(0);
    return false;
  }

  const INF = 30_000;
  const dist = new Uint16Array(n);
  let anyWet = false;
  let anyDry = false;
  let anyInvalid = false;
  for (let i = 0; i < n; i++) {
    if (!valid[i]) {
      dist[i] = INF;
      anyInvalid = true;
    } else if (mmh[i]! >= RAIN_CUFF_EDGE_MMH) {
      dist[i] = INF;
      anyWet = true;
    } else {
      dist[i] = 0;
      anyDry = true;
    }
  }
  const hasCuff = anyWet && anyDry;
  if (!hasCuff && !anyInvalid) {
    outData.fill(0);
    return false;
  }

  if (hasCuff) {
    // Forward Chamfer 3-4 pass (valid cells only; distance never propagates through missing coverage).
    for (let y = 0; y < rows; y++) {
      const row = y * cols;
      for (let x = 0; x < cols; x++) {
        const i = row + x;
        let d = dist[i]!;
        if (d === 0 || !valid[i]) continue;
        if (x > 0 && valid[i - 1] && dist[i - 1]! + 3 < d) d = dist[i - 1]! + 3;
        if (y > 0) {
          const up = i - cols;
          if (valid[up] && dist[up]! + 3 < d) d = dist[up]! + 3;
          if (x > 0 && valid[up - 1] && dist[up - 1]! + 4 < d) d = dist[up - 1]! + 4;
          if (x + 1 < cols && valid[up + 1] && dist[up + 1]! + 4 < d) d = dist[up + 1]! + 4;
        }
        dist[i] = d;
      }
    }

    // Backward Chamfer 3-4 pass (valid cells only).
    for (let y = rows - 1; y >= 0; y--) {
      const row = y * cols;
      for (let x = cols - 1; x >= 0; x--) {
        const i = row + x;
        let d = dist[i]!;
        if (d === 0 || !valid[i]) continue;
        if (x + 1 < cols && valid[i + 1] && dist[i + 1]! + 3 < d) d = dist[i + 1]! + 3;
        if (y + 1 < rows) {
          const dn = i + cols;
          if (valid[dn] && dist[dn]! + 3 < d) d = dist[dn]! + 3;
          if (x + 1 < cols && valid[dn + 1] && dist[dn + 1]! + 4 < d) d = dist[dn + 1]! + 4;
          if (x > 0 && valid[dn - 1] && dist[dn - 1]! + 4 < d) d = dist[dn - 1]! + 4;
        }
        dist[i] = d;
      }
    }
  }

  const [cr, cg, cb] = styles.rainEdge.cuffRgb;
  const [mr, mg, mb] = styles.darkChrome ? MISSING_DARK_RGB : MISSING_LIGHT_RGB;
  const missingHatchAlpha = styles.darkChrome ? MISSING_DARK_HATCH_ALPHA : MISSING_LIGHT_HATCH_ALPHA;
  const missingVeilAlpha = styles.darkChrome ? MISSING_DARK_VEIL_ALPHA : MISSING_LIGHT_VEIL_ALPHA;
  const cuffCells = 13.5;
  const maxAlpha = styles.rainEdge.cuffMaxAlpha;

  let maxPlacedAlpha = 0;
  for (let y = 0; y < rows; y++) {
    const row = y * cols;
    for (let x = 0; x < cols; x++) {
      const i = row + x;
      const off = i * 4;
      if (!valid[i]) {
        const alpha = ((x + y) & 3) === 0 ? missingHatchAlpha : missingVeilAlpha;
        if (alpha > maxPlacedAlpha) maxPlacedAlpha = alpha;
        outData[off] = mr;
        outData[off + 1] = mg;
        outData[off + 2] = mb;
        outData[off + 3] = alpha;
        continue;
      }
      const dRaw = dist[i]!;
      if (!hasCuff || dRaw === 0 || dRaw === INF) {
        outData[off] = 0;
        outData[off + 1] = 0;
        outData[off + 2] = 0;
        outData[off + 3] = 0;
        continue;
      }
      const dCells = (dRaw - 3) / 3;
      const t = Math.max(0, 1 - dCells / cuffCells);
      const cuffFade = t * t * (1.2 - 0.2 * t);
      const alpha = Math.min(132, Math.round(maxAlpha * cuffFade));
      if (alpha > maxPlacedAlpha) maxPlacedAlpha = alpha;

      outData[off] = cr;
      outData[off + 1] = cg;
      outData[off + 2] = cb;
      outData[off + 3] = alpha;
    }
  }
  return maxPlacedAlpha > 0;
}
