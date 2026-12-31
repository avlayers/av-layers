/** Civil twilight over a map view. Only area forecasts need this bound. */
import { solarPosition } from '@av/solar';
import { TWILIGHT_DEG } from './facts.ts';
import { UNITS_PER_DEGREE, latLon, type Box } from './geo.ts';

/** Buffer for map samples just beyond the edges of the view. */
const SAMPLING_MARGIN = { scale: 1.35, extraDeg: 1 } as const;

/** Whether a world box at `at` is all dark, all lit, or close enough to civil twilight to require per-point checks. */
export function daylightInBox([x0, y0, x1, y1]: Box, at: number): 'dark' | 'lit' | 'mixed' {
  const north = latLon([x0, y0]).lat;
  const south = latLon([x1, y1]).lat;
  const dLat = Math.abs(north - south);
  const dLon = Math.abs(x1 - x0) / UNITS_PER_DEGREE;
  const midLat = (north + south) / 2;
  const midLon = (x0 + x1) / 2048 - 180;
  /* Solar elevation is 1-Lipschitz in great-circle angle. */
  const margin = Math.hypot(dLat / 2, dLon / 2) * SAMPLING_MARGIN.scale + SAMPLING_MARGIN.extraDeg;
  const { elevationDeg, isDaylight } = solarPosition(midLat, midLon, at, TWILIGHT_DEG);
  if (!Number.isFinite(elevationDeg) || Math.abs(elevationDeg - TWILIGHT_DEG) <= margin) return 'mixed';
  return isDaylight ? 'lit' : 'dark';
}
