import { type WindBarbGeometry } from './wind-barb.ts';

type Point = readonly [number, number];
/** px. */
const CALM_RADIUS = 3;

/** A barb's outline and fill, or the calm ring, at the origin. */
export function barbShapeMarkup(geometry: WindBarbGeometry): string {
  if (geometry.calm) return `<circle r="${CALM_RADIUS}" class="wg-barb-rim"/><circle r="${CALM_RADIUS}" class="wg-barb"/>`;
  return ['wg-barb-rim', 'wg-barb'].map(className => `<path d="${geometry.staff}" class="${className}"/>${geometry.flags.map(flag =>
    `<path d="${flag}" class="${className === 'wg-barb' && flag.endsWith('Z') ? 'wg-barb wg-barb-flag' : className}"/>`).join('')}`).join('');
}

// The flat bottom is the indicated cloud base; every lobe is above it.
const cloudCurves: readonly (readonly [Point, Point, Point, Point])[] = [
  [[-20, 0], [-27, 0], [-28, -10], [-20, -13]],
  [[-20, -13], [-20, -21], [-8, -24], [-3, -17]],
  [[-3, -17], [4, -28], [19, -23], [20, -14]],
  [[20, -14], [30, -14], [32, 0], [22, 0]],
];
export const CLOUD_PATH = `M${cloudCurves[0]![0].join(' ')}${cloudCurves.map(curve => `C${curve.slice(1).flat().join(' ')}`).join('')}Z`;
/**
 * @internal The map's storm bolt in a unit square: `BOLT_POINTS` in the preview's `features/sky/bolt-shape.ts`, copied
 * because importing it from here costs the first forecast 123 B gzip; the preview's `storm-bolts.test.ts` keeps them equal.
 */
export const BOLT_POINTS = [[0.58, 0.02], [0.18, 0.56], [0.46, 0.56], [0.34, 0.98], [0.82, 0.4], [0.54, 0.4], [0.7, 0.02]] as const;
