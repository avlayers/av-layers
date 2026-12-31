/** Pictures of the layers about wind, clouds, storms and haze. */
import type { Facts } from '@av/pilot';
import { shapes } from '@av/sky';
import { windAt } from '@av/air';
import { clamp, f, mix } from '@av/air/math';
import { circle, group, path } from '@av/sky/svg';
import { S, shownLayer } from '@av/state';
import { valueReader } from '../../map/fields.ts';
import { verdictOnMap } from '../../map/layers.ts';
import { isMapHidden } from '../../parts/pane/index.ts';
import { HILL, line, type Draw } from './pieces.ts';

/** Wind speed at the selected map altitude from the place's forecast, m/s. Loads nothing. */
export function speedFromFacts(facts: Facts | null): number | null {
  if (!facts) return null;
  const { height } = S.map;
  /* as on the map. The top is null for unknown lift too */
  const isWithoutLift = height.kind === 'top' && facts.climb === 0;
  if (height.kind === 'surface' || isWithoutLift) return facts.wind?.speed ?? null;
  let z: number | null;
  if (height.kind === 'sea') {
    if (height.metres < facts.hour.ground) return null;
    z = height.metres;
  } else if (height.kind === 'ground') z = facts.hour.ground + height.metres;
  else z = facts.top;
  return z === null ? null : (windAt(facts.hour, z)?.speed ?? null);
}

/** Longer lines are stronger wind at the height of the layer. */
export const speedThumb: Draw = ({ facts }, spot) => {
  const speed =
    (!isMapHidden() && (S.map.wind || shownLayer() === 'speed') ? valueReader('speed')?.(...spot.at) : null) ??
    speedFromFacts(facts) ??
    0;
  const long = 14 + 26 * clamp(speed / 12.5);
  const lines = [5, 13, 21].map(
    (y, i) => `M${f(6 + i * 4)} ${y}q${f(long * 0.3)} -3 ${f(long * 0.55)} 0t${f(long * 0.45)} -.5`
  );
  return HILL + line('wind', lines.join(''), { verdict: verdictOnMap(speed) });
};
export const gustThumb: Draw = ({ facts }) => {
  const speed = facts?.gust ?? facts?.wind?.speed ?? 0;
  return HILL + shapes.windsock(17, 31, { speed, side: 'front' }, { scale: 1.15, pole: 22 });
};
export const baseThumb: Draw = ({ facts }, spot) => {
  const base = facts?.air.cumulus ?? null;
  const baseLine = (y: number, isKnown: boolean): string =>
    path('thumb-base', `M4 ${f(y + 1.5)}h52`, { faint: !isKnown });
  if (base === null) return HILL + baseLine(16, false);
  const y = mix(24, 15, clamp((base - spot.alt + 200) / 1500));
  return HILL + shapes.cloud(34, y, 38, 15, { seed: 3 }) + baseLine(y, true);
};
/** Storm energy of a dark cloud with a full bolt, J/kg. */
const FULL_CAPE = 1500;
export const capeThumb: Draw = ({ facts }) => {
  const share = clamp((facts?.hour.cape ?? 0) / FULL_CAPE);
  const bolt = group('thumb-bolt', shapes.bolt(30, 24, 1.5), { share: clamp(share * 2) });
  return shapes.cloud(30, 19, 42, 19, { grey: share > 0.3, seed: 4 }) + HILL + bolt;
};
/** More of these for more cloud. */
const CLOUDS = [
  { x: 16, y: 15, wide: 26 },
  { x: 40, y: 18, wide: 28 },
  { x: 27, y: 10, wide: 23 },
  { x: 52, y: 11, wide: 22 },
  { x: 6, y: 9, wide: 22 }
] as const;
export const coverThumb: Draw = ({ facts }) => {
  const cover = facts?.hour.cover.all ?? null;
  const count = cover ? Math.max(1, Math.round(cover * CLOUDS.length)) : 0;
  const grey = !!facts?.deck;
  const clouds = CLOUDS.slice(0, count).map(({ x, y, wide }, i) =>
    shapes.cloud(x, y, wide, wide * 0.4, { grey, seed: i })
  );
  return circle('thumb-sun', 46, 7, 6) + HILL + clouds.join('');
};
/** Visibility of a clear picture, and the one used if it is not known, m. */
const CLEAR = 20_000;
const DEFAULT_VISIBILITY = 10_000;
/** Farthest first: its opacity in haze, and how much clear air adds. */
const RIDGES = [
  { d: 'M0 22l9-7 8 4 11-11 10 9 8-5 14 9v19H0z', min: 0.18, more: 0.16 },
  { d: 'M0 29l12-7 9 4 13-9 11 8 15-3v18H0z', min: 0.3, more: 0.34 },
  { d: 'M0 36l14-6 12 4 14-6 20 7v5H0z', min: 0.6, more: 0.4 }
] as const;
export const sightThumb: Draw = ({ facts }) => {
  const clear = clamp((facts?.hour.sight ?? DEFAULT_VISIBILITY) / CLEAR);
  const ridges = RIDGES.map(({ d, min, more }) => path('thumb-ridge', d, { seen: min + more * clear }));
  return circle('thumb-sun', 14, 7, 5.5, { seen: 0.35 + 0.65 * clear }) + ridges.join('');
};
