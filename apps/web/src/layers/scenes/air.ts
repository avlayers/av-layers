/** Wind, clouds, storms and haze. */
import { windVerdict, type Verdict } from '@av/pilot';
import { shapes, sock } from '@av/sky';
import { clamp, f, mix } from '@av/sky/math';
import { light } from '@av/tokens';
import { S } from '../../core/state.ts';
import { heightText, U } from '../../core/world.ts';
import { DEEP, edged, GROUND, HILL, NONE, UNKNOWN, type Draw } from './pieces.ts';

const WIND_INK: Readonly<Partial<Record<Verdict, string>>> = { no: light.no, care: '#c77700' };
const GUSTS = [9, 17, 25] as const;
/** Three lines of wind high up, longer when it is stronger. */
export const speedScene: Draw = ({ facts }) => {
  const wind = facts?.aloft ?? null;
  const speed = wind?.speed ?? 0;
  const ink = WIND_INK[windVerdict(S.limits, speed)] ?? DEEP;
  const long = 14 + 26 * clamp(speed / 12.5);
  const lines = GUSTS.map((y, i) =>
    edged(`M${f(6 + i * 4)} ${y}q${f(long * 0.3)} -3 ${f(long * 0.55)} 0t${f(long * 0.45)} -.500`, ink, 2.4)
  );
  return { art: HILL + lines.join(''), number: wind ? U().wind(speed) : UNKNOWN };
};
export const gustScene: Draw = ({ facts }) => {
  const gust = facts?.gust ?? null;
  const pole = `<path d="M17 31v-25" stroke="${DEEP}" stroke-width="2.400" stroke-linecap="round"/>`;
  const streaming = sock(17, 8, gust ?? facts?.wind?.speed ?? 0, 1, 1.15);
  return { art: HILL + pole + streaming, number: gust === null ? UNKNOWN : U().wind(gust) };
};
/** The base of the cloud over the hill, dashed. */
export const baseScene: Draw = ({ facts }, spot) => {
  const base = facts?.deck?.lo ?? facts?.base ?? null;
  const line = (y: number, strength: number): string =>
    `<path d="M4 ${f(y + 1.5)}h52" stroke="${DEEP}" stroke-width="1.500" stroke-dasharray="2 3" stroke-linecap="round" stroke-opacity="${strength}"/>`;
  if (base === null) return { art: HILL + line(20, 0.3), number: NONE };
  const y = mix(27, 15, clamp((base - spot.alt + 200) / 1500));
  return { art: HILL + shapes.cloud(34, y, 38, 15, { seed: 3 }) + line(y, 1), number: heightText(base, spot) };
};
/** Storm energy: a cloud that darkens, and a bolt that comes out of it, J/kg. */
const FULL_CAPE = 1500;
export const capeScene: Draw = ({ facts }) => {
  const cape = facts?.hour.cape ?? null;
  const share = clamp((cape ?? 0) / FULL_CAPE);
  const bolt = `<g opacity="${f(0.35 + 0.65 * clamp(share * 2))}">${shapes.bolt(30, 28, 1.5)}</g>`;
  const cloud = shapes.cloud(30, 23, 42, 19, { grey: share > 0.3, seed: 4 });
  return { art: cloud + HILL + bolt, number: cape === null ? UNKNOWN : String(Math.round(cape / 10) * 10) };
};
/** Clouds come in this order as the sky closes. */
const HEAPS = [
  { x: 16, y: 19, wide: 26 },
  { x: 40, y: 22, wide: 28 },
  { x: 27, y: 14, wide: 23 },
  { x: 52, y: 15, wide: 22 },
  { x: 6, y: 13, wide: 22 }
] as const;
export const coverScene: Draw = ({ facts }) => {
  const cover = facts?.hour.cover.all ?? null;
  const count = cover ? Math.max(1, Math.round(cover * HEAPS.length)) : 0;
  const grey = (facts?.deck?.cover ?? 0) > 0.5;
  const sun = '<circle cx="46" cy="11" r="6" fill="#ffd54a" stroke="#fff" stroke-width="1.500"/>';
  const clouds = HEAPS.slice(0, count).map(({ x, y, wide }, i) =>
    shapes.cloud(x, y, wide, wide * 0.4, { grey, seed: i })
  );
  const number = cover === null ? UNKNOWN : `${Math.round(cover * 10) * 10}%`;
  return { art: sun + HILL + clouds.join(''), number };
};
/** A view this long is as clear as it gets, and what stands for an unknown one, m. */
const CLEAR = 55_000;
const USUAL = 25_000;
/** Three ridges that sink into the haze, the farthest first: how strong they are in it, and how much clear air adds. */
const RIDGES = [
  { d: 'M0 26l9-7 8 4 11-11 10 9 8-5 14 9v19H0z', least: 0.18, more: 0.16 },
  { d: 'M0 33l12-7 9 4 13-9 11 8 15-3v18H0z', least: 0.3, more: 0.34 },
  { d: 'M0 40l14-6 12 4 14-6 20 7v5H0z', least: 0.6, more: 0.4 }
] as const;
export const sightScene: Draw = ({ facts }) => {
  const sight = facts?.hour.sight ?? null;
  const clear = clamp((sight ?? USUAL) / CLEAR);
  const sun = `<circle cx="14" cy="11" r="5.500" fill="#ffd54a" fill-opacity="${f(0.35 + 0.65 * clear)}"/>`;
  const ridges = RIDGES.map(
    ({ d, least, more }) => `<path d="${d}" fill="${GROUND}" fill-opacity="${(least + more * clear).toFixed(2)}"/>`
  );
  return { art: sun + ridges.join(''), number: sight === null ? UNKNOWN : U().sight(sight) };
};
