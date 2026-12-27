import { contourLines, type GeoPt } from '@av/client/contours';
import { invMercY } from '../map/mercator';
import { SHOWER_CONTOUR_MMH, SHOWER_FLOOR_MMH, type PrecipField } from './precip-field';

const SQUALL_CONTOUR_MMH = 8.0;
const CONTOUR_COLS = 80;
const CONTOUR_ROWS = 80;

export interface RainContourGeoJson {
  readonly type: 'FeatureCollection';
  readonly features: Array<{
    readonly type: 'Feature';
    readonly properties: { readonly tier: 'shower' | 'squall'; readonly mmh: number };
    readonly geometry: { readonly type: 'LineString'; readonly coordinates: Array<[number, number]> };
  }>;
}

/** Extracts oriented storm-cell perimeter contours: a crisp dry-halo perimeter plus the squall core. */
export function buildRainContourGeoJson(field: PrecipField): RainContourGeoJson {
  if (field.maxMmh < SHOWER_CONTOUR_MMH || field.cols < 2 || field.rows < 2) {
    return { type: 'FeatureCollection', features: [] };
  }
  const cols = Math.min(CONTOUR_COLS, field.cols);
  const rows = Math.min(CONTOUR_ROWS, field.rows);
  const grid = new Float32Array(cols * rows);
  const valid = field.hasInvalid ? new Uint8Array(cols * rows) : undefined;
  // Half a contour spacing in field cells: a shower anywhere in that footprint holds the sample at its floor.
  const halfX = (field.cols - 1) / (cols - 1) / 2, halfY = (field.rows - 1) / (rows - 1) / 2;
  for (let y = 0; y < rows; y++) {
    const sy = (y / (rows - 1)) * (field.rows - 1);
    const y0 = sy | 0, y1 = Math.min(field.rows - 1, y0 + 1), fy = sy - y0;
    const top = Math.max(0, Math.ceil(sy - halfY)), bottom = Math.min(field.rows - 1, Math.floor(sy + halfY));
    for (let x = 0; x < cols; x++) {
      const sx = (x / (cols - 1)) * (field.cols - 1);
      const x0 = sx | 0, x1 = Math.min(field.cols - 1, x0 + 1), fx = sx - x0;
      const left = Math.max(0, Math.ceil(sx - halfX)), right = Math.min(field.cols - 1, Math.floor(sx + halfX));
      const outIdx = y * cols + x;
      if (valid) {
        let footprintValid = true;
        for (let r = top; r <= bottom && footprintValid; r++) {
          const rowOff = r * field.cols;
          for (let c = left; c <= right; c++) {
            if (!field.valid[rowOff + c]) { footprintValid = false; break; }
          }
        }
        if (!footprintValid) {
          grid[outIdx] = 0;
          continue;
        }
        valid[outIdx] = 1;
      }
      const i00 = y0 * field.cols + x0;
      const i10 = y0 * field.cols + x1;
      const i01 = y1 * field.cols + x0;
      const i11 = y1 * field.cols + x1;
      let v: number;
      if (valid && (!field.valid[i00] || !field.valid[i10] || !field.valid[i01] || !field.valid[i11])) {
        const nx = fx < 0.5 ? x0 : x1;
        const ny = fy < 0.5 ? y0 : y1;
        v = field.mmh[ny * field.cols + nx]!;
      } else {
        const v00 = field.mmh[i00]!;
        const v10 = field.mmh[i10]!;
        const v01 = field.mmh[i01]!;
        const v11 = field.mmh[i11]!;
        v = (v00 * (1 - fx) + v10 * fx) * (1 - fy) + (v01 * (1 - fx) + v11 * fx) * fy;
      }
      if (v < SHOWER_FLOOR_MMH) {
        for (let r = top; r <= bottom && v < SHOWER_FLOOR_MMH; r++) {
          const rowOff = r * field.cols;
          for (let c = left; c <= right; c++) {
            if (valid && !field.valid[rowOff + c]) continue;
            v = Math.max(v, Math.min(field.mmh[rowOff + c]!, SHOWER_FLOOR_MMH));
          }
        }
      }
      grid[outIdx] = v;
    }
  }

  const toGeo = (gx: number, gy: number): GeoPt => {
    const lon = field.west + (gx / (cols - 1)) * (field.east - field.west);
    const my = field.yNorth - (gy / (rows - 1)) * (field.yNorth - field.ySouth);
    return [lon, invMercY(my)];
  };

  const features: RainContourGeoJson['features'] = [];

  const levels: ReadonlyArray<{ tier: 'shower' | 'squall'; mmh: number }> = [
    { tier: 'shower', mmh: SHOWER_CONTOUR_MMH },
    { tier: 'squall', mmh: SQUALL_CONTOUR_MMH }
  ];

  for (const { tier, mmh } of levels) {
    if (field.maxMmh < mmh) continue;
    const rings = contourLines(grid, cols, rows, mmh, toGeo, { valid, minVertices: 4 });
    for (const ring of rings) {
      features.push({
        type: 'Feature',
        properties: { tier, mmh },
        geometry: { type: 'LineString', coordinates: ring }
      });
    }
  }
  return { type: 'FeatureCollection', features };
}
