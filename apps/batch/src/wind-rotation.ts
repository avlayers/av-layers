import { gridVectorToEarth, type GridGeometry } from '@av/contracts';
import type { AuxField } from '@av/forecast/inputs';

/** Per active cell, the turn from grid-relative to true-north winds. */
export interface WindRotations { readonly cos: Float64Array; readonly sin: Float64Array }

/** Rotations for `active` cells of a `width`-column grid; `invalid` names the error for a cell the geometry cannot turn. */
export function windRotations(geometry: GridGeometry, width: number, active: Uint32Array, invalid: (cell: number) => Error): WindRotations {
  const cos = new Float64Array(active.length), sin = new Float64Array(active.length);
  for (let i = 0; i < active.length; i++) {
    const cell = active[i]!, x = cell % width;
    const point = geometry.gridToGeographic(x, (cell - x) / width);
    const metrics = point && geometry.rotationAndMetrics(point.lat, point.lon);
    if (!metrics) throw invalid(cell);
    cos[i] = metrics.cos;
    sin[i] = metrics.sin;
  }
  return { cos, sin };
}

/** Turns `u`/`v` to east/north in place with `rotations` (none: already earth-relative); a missing or non-finite component makes both missing. */
export function rotateToEarth(u: AuxField, v: AuxField, rotations?: WindRotations): void {
  for (let i = 0; i < u.values.length; i++) {
    if (u.missing[i] || v.missing[i] || !Number.isFinite(u.values[i]) || !Number.isFinite(v.values[i])) {
      u.missing[i] = v.missing[i] = 1; u.values[i] = v.values[i] = NaN;
    } else if (rotations) {
      const earth = gridVectorToEarth(u.values[i]!, v.values[i]!, { cos: rotations.cos[i]!, sin: rotations.sin[i]! });
      u.values[i] = earth.east; v.values[i] = earth.north;
    }
  }
}
