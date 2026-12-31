/** Pictures of the layers about wind, clouds, storms and haze. */
import type { Facts, Spot } from '@av/pilot';
import { shapes } from '@av/sky';
import { topOf, windAt, type Hour } from '@av/air';
import { clamp, f, mix } from '@av/air/math';
import { circle, group, path } from '@av/sky/svg';
import { S, shownLayer, type Assessment } from '@av/state';
import { launchWinds, type MapWind } from '../../map/fields.ts';
import { verdictOnMap } from '../../map/layers.ts';
import { isMapHidden } from '../../parts/pane/index.ts';
import { HILL, line, type Draw } from './pieces.ts';

/** The altitude of the map's wind over a place, m above the sea. Null at the surface, undefined if it is not known or below the ground. */
function altitudeOver({ ground, lift }: Hour): number | null | undefined {
  const { height } = S.map;
  if (height.kind === 'surface') return null;
  if (height.kind === 'top') return topOf(lift);
  if (height.kind === 'ground') return ground + height.metres;
  return height.metres < ground ? undefined : height.metres;
}
/** The wind at the altitude of the map from the forecast of a place. */
function windFrom(facts: Facts | null): MapWind {
  const z = facts ? altitudeOver(facts.hour) : undefined;
  if (!facts || z === undefined) return { speed: null, isAtSurface: false };
  const wind = z === null ? facts.wind : windAt(facts.hour, z);
  return { speed: wind?.speed ?? null, isAtSurface: z === null };
}
/** The same from the map where it has the wind. Loads nothing. */
export const windFor = ({ facts }: Assessment, { at }: Spot): MapWind =>
  !isMapHidden() && (S.map.wind || shownLayer() === 'speed') ? launchWinds()(facts, at) : windFrom(facts);

/** Longer lines are stronger wind at the height of the layer. */
export const speedThumb: Draw = (assessment, spot) => {
  const shown = windFor(assessment, spot);
  const { speed, isAtSurface } = shown.speed === null ? windFrom(assessment.facts) : shown;
  const long = 14 + 26 * clamp((speed ?? 0) / 12.5);
  const lines = [5, 13, 21].map(
    (y, i) => `M${f(6 + i * 4)} ${y}q${f(long * 0.3)} -3 ${f(long * 0.55)} 0t${f(long * 0.45)} -.5`
  );
  return HILL + line('wind', lines.join(''), { verdict: verdictOnMap(speed ?? 0, isAtSurface) });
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
