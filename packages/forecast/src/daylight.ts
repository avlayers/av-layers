import { LIFT_METHOD_PARAMETERS, prepareGridGeometry, type Grid } from '@av/contracts';
import { createGridDaylightTester } from '@av/solar/grid';

export function buildIntervalDaylightTimestampsMs(
  startMs: number,
  endMs: number
): readonly number[] {
  if (!Number.isFinite(endMs)) {
    throw new RangeError('Daylight interval requires a finite end timestamp');
  }
  if (Number.isFinite(startMs) && startMs < endMs) {
    return [startMs, 0.5 * (startMs + endMs), endMs];
  }
  return [endMs];
}

const { minimumSolarElevationDeg } = LIFT_METHOD_PARAMETERS;

export function createMaskDaylightTester(grid: Grid, timestampsMs: readonly number[]): (cellIndex: number) => boolean {
  if (timestampsMs.length === 0) {
    return () => true;
  }
  if (grid.kind === 'regular-latlon') {
    return createGridDaylightTester(grid, timestampsMs, minimumSolarElevationDeg);
  }
  const geom = prepareGridGeometry(grid);
  return createGridDaylightTester(
    {
      kind: 'projected',
      width: grid.width,
      height: grid.height,
      gridToGeographic: (col, row) => geom.gridToGeographic(col, row)
    },
    timestampsMs,
    minimumSolarElevationDeg
  );
}
