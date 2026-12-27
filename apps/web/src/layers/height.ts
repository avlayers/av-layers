/** The altitudes of the wind on the map: the surface, steps above the ground or above the sea, and the top of the lift. */
import { valueOf, type WindHeight } from '@av/feed';
import { clamp } from '@av/sky/math';
import { placeNow } from '../core/bars.ts';
import { S } from '../core/state.ts';

/** The altitudes of the slider between its two ends, m. With a `power` below 1 the lowest ones have more room. */
export const RANGE = {
  ground: { from: 50, to: 3000, step: 50, power: 0.55 },
  sea: { from: 800, to: 3800, step: 100, power: 1 }
} as const;
/** What the pilot measures altitudes from. */
export const reference = (): keyof typeof RANGE => (S.above ? 'ground' : 'sea');
/** The nearest step to an altitude in this reference. */
export function heightAbove(metres: number): WindHeight {
  const kind = reference();
  const { from, to, step } = RANGE[kind];
  return { kind, metres: clamp(Math.round(metres / step) * step, from, to) };
}
/** The next altitude up or down. */
export function heightBeside(height: WindHeight, by: 1 | -1): WindHeight {
  const { from, to, step } = RANGE[reference()];
  if (height.kind === 'top') return by > 0 ? height : heightAbove(to);
  if (height.kind === 'surface') return by > 0 ? heightAbove(from) : height;
  const metres = height.metres + by * step;
  if (metres < from) return { kind: 'surface' };
  return metres > to ? { kind: 'top' } : heightAbove(metres);
}
/** Sets the altitude. The values in the charts are at the same one again. */
export function setHeight(height: WindHeight): void {
  S.map.height = height;
  S.probe = null;
}
/** The altitudes before and after the last switch. */
let turned: { readonly from: WindHeight; readonly to: WindHeight } | null = null;
/** Switches between altitudes above the ground and above the sea. The wind on the map stays the same. A second switch undoes the first one. */
export function turnHeights(): void {
  S.above = !S.above;
  const from = S.map.height;
  if (from.kind === 'top' || from.kind === 'surface') return;
  const ground = valueOf(placeNow())?.alt ?? 0;
  setHeight(turned?.to === from ? turned.from : heightAbove(from.metres + (S.above ? -ground : ground)));
  turned = { from, to: S.map.height };
}
