import * as z from './zod.ts';
import { validGridCellCount, validLambertProjection, MAX_GRID_DIMENSION } from './geometry.js';

const finite = z.number();
const step = finite.check(z.refine(value => value !== 0, 'Grid spacing must be nonzero'));
const latitude = finite.check(z.gte(-90), z.lte(90));
const interiorLatitude = finite.check(z.gt(-90), z.lt(90));
const common = {
  width: z.number().check(z.int(), z.positive(), z.lte(MAX_GRID_DIMENSION)),
  height: z.number().check(z.int(), z.positive(), z.lte(MAX_GRID_DIMENSION)),
  earthRadiusM: finite.check(z.positive())
};

export const regularLatLonGridSchema = z.object({
  kind: z.literal('regular-latlon'), ...common,
  lon0: finite, lat0: latitude, dx: step, dy: step, wrapLongitude: z.boolean()
});
export const lambertConformalGridSchema = z.object({
  kind: z.literal('lambert-conformal'), ...common,
  centralMeridianDeg: finite.check(z.gte(-180), z.lte(180)),
  latitudeOfOriginDeg: interiorLatitude,
  standardParallel1Deg: interiorLatitude,
  standardParallel2Deg: interiorLatitude,
  /** Coordinates of the first mass-grid cell relative to the projection origin. */
  x0M: finite, y0M: finite, dxM: step, dyM: step,
  wrapLongitude: z.literal(false)
});
export const rotatedLatLonGridSchema = z.object({
  kind: z.literal('rotated-latlon'), ...common,
  lon0: finite.check(z.gte(-180), z.lte(180)),
  lat0: latitude,
  dx: finite.check(z.positive()),
  dy: finite.check(z.positive()),
  southPoleLatDeg: interiorLatitude,
  southPoleLonDeg: finite.check(z.gte(-180), z.lte(180)),
  wrapLongitude: z.literal(false)
});
export const gridSchema = z.discriminatedUnion('kind', [regularLatLonGridSchema, lambertConformalGridSchema, rotatedLatLonGridSchema]).check(z.superRefine((grid, ctx) => {
  if (!validGridCellCount(grid)) {
    ctx.addIssue({ code: 'custom', message: 'Grid cell indices exceed uint32' });
  }
  if (grid.kind === 'lambert-conformal' && !validLambertProjection(grid)) {
    ctx.addIssue({ code: 'custom', message: 'Degenerate Lambert standard parallels or origin' });
  }
}));
export type RegularLatLonGrid = z.infer<typeof regularLatLonGridSchema>;
export type LambertConformalGrid = z.infer<typeof lambertConformalGridSchema>;
export type RotatedLatLonGrid = z.infer<typeof rotatedLatLonGridSchema>;
export type Grid = z.infer<typeof gridSchema>;

/** Compare declared geometry, independent of JSON property insertion order. */
export function sameGrid(left: Grid, right: Grid): boolean {
  const a = gridSchema.safeParse(left), b = gridSchema.safeParse(right);
  return a.success && b.success && JSON.stringify(a.data) === JSON.stringify(b.data);
}
