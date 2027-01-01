/** The altitudes of the wind on the map: the surface, steps above the ground or above the sea, and the top of the lift. */
import { valueOf, WIND_TOP, type WindHeight } from '@av/feed';
import { clamp } from '@av/air/math';
import { update, beforeDraw, isWindShown, placeNow, S } from '@av/state';
import { windReading } from '../map/fields.ts';
import { isMapHidden } from '../parts/pane/index.ts';

/** The altitudes of the slider between its two ends, m. With a `power` below 1 the lowest ones have more room. */
export const RANGE = {
  ground: { from: 50, to: WIND_TOP.ground, step: 50, power: 0.55 },
  sea: { from: 100, to: WIND_TOP.sea, step: 100, power: 0.8 }
} as const;
/** What the pilot measures altitudes from. */
export const reference = (): keyof typeof RANGE => (S.above ? 'ground' : 'sea');
/** The nearest step to an altitude in this reference. */
export function heightAbove(metres: number): Extract<WindHeight, { metres: number }> {
  const kind = reference();
  const { from, to, step } = RANGE[kind];
  return { kind, metres: clamp(Math.round(metres / step) * step, from, to) };
}
/** Above the sea: the lowest altitude with wind in the middle of the map, as in v1; 0 while unknown or the map is covered. */
function lowestHere(): number {
  if (reference() !== 'sea' || !isWindShown() || S.full || isMapHidden()) return 0;
  const floor = valueOf(windReading())?.floor?.(S.map.x, S.map.y);
  /* the first step above it: floors are between steps or on one */
  return floor == null ? 0 : heightAbove(floor + 50.1).metres;
}
/** The next altitude up or down. Below the lowest one with wind is the surface. */
export function heightBeside(height: WindHeight, by: 1 | -1): WindHeight {
  const { from, to, step } = RANGE[reference()];
  const lowest = Math.max(from, lowestHere());
  if (height.kind === 'top') return by > 0 ? height : heightAbove(to);
  if (height.kind === 'surface') return by > 0 ? heightAbove(lowest) : height;
  const metres = height.metres + by * step;
  if (metres < lowest) return { kind: 'surface' };
  return metres > to ? { kind: 'top' } : heightAbove(metres);
}
/** Sets the altitude. The values in the charts are at the same one again. */
export function setHeight(height: WindHeight): void {
  update(S.map, { height });
  update(S, { probe: null });
}
/** The altitudes before and after the last switch. */
let turned: { readonly from: WindHeight; readonly to: WindHeight } | null = null;
/** Switches between altitudes above the ground and above the sea. The wind on the map stays the same. A second switch undoes the first one. */
export function turnHeights(): void {
  update(S, { above: !S.above });
  const from = S.map.height;
  if (from.kind === 'top' || from.kind === 'surface') return;
  const ground = valueOf(placeNow())?.alt ?? 0;
  setHeight(turned?.to === from ? turned.from : heightAbove(from.metres + (S.above ? -ground : ground)));
  turned = { from, to: S.map.height };
}
/* below the ground in the middle of the view, the wind is that of the lowest altitude above it (#1184) */
beforeDraw(() => {
  const { height } = S.map;
  if (height.kind !== 'sea') return;
  const lowest = lowestHere();
  if (height.metres >= lowest) return;
  setHeight(heightAbove(lowest));
  if (turned?.to === height) turned = { ...turned, to: S.map.height };
});
