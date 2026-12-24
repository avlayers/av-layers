/** Lee waves behind the ridges a line crosses, invented: rising and sinking bands that lean into the wind and fade downwind, a rotor under the first crest. */
import type { AirColumn } from '@av/feed';
import { distance, type Pos, type Relief } from '@av/pilot';
import { clamp } from '@av/sky/math';
import { ORIGIN } from './ground.ts';
import type { Weather } from './weather/index.ts';

const COLUMNS = 61;
const HEIGHTS = Array.from({ length: 27 }, (_, i) => 400 + i * 240);
const KMH = 3.6;

export function waveCut(weather: Weather, relief: Relief, from: Pos, to: Pos, t: number): readonly AirColumn[] {
  const length = distance(from, to);
  const on = (share: number): Pos => [from[0] + (to[0] - from[0]) * share, from[1] + (to[1] - from[1]) * share];
  const ground = Array.from({ length: COLUMNS }, (_, i) => relief.at(...on(i / (COLUMNS - 1))));
  const flat = Math.hypot(to[0] - from[0], to[1] - from[1]) || 1;
  const east = (to[0] - from[0]) / flat;
  const north = (from[1] - to[1]) / flat;
  const [mx, my] = on(0.5);
  const push = (z: number) => {
    const [u, v] = weather.wind(mx - ORIGIN[0], my - ORIGIN[1], z, t);
    return (u * east - v * north) / KMH;
  };
  const strong = push(3200) * KMH;
  const strength = clamp((strong - 24) / 34);
  const wavelength = 5.2 + strong * 0.055;
  const crests: { readonly km: number; readonly high: number }[] = [];
  ground.forEach((height, i) => {
    if (height === null || height < 1700 || i < 2 || i > COLUMNS - 5) return;
    const around = ground.slice(Math.max(0, i - 4), i + 5).map(z => z ?? 0);
    if (
      height === Math.max(...around) &&
      (!crests.length || (i / (COLUMNS - 1)) * (length / 1000) - crests.at(-1)!.km > 2.6)
    )
      crests.push({ km: (i / (COLUMNS - 1)) * (length / 1000), high: height });
  });
  const rise = (km: number, z: number): number => {
    let sum = 0;
    for (const { km: crest, high } of crests) {
      const d = km - crest + ((z - 2500) / 1000) * 0.45;
      if (d > -2.2)
        sum +=
          clamp((high - 1500) / 1200) *
          -Math.sin((2 * Math.PI * d) / wavelength) *
          Math.exp(-Math.max(0, d) / (wavelength * 1.9)) *
          (d < 0 ? 1 + d / 2.2 : 1);
    }
    return sum * strength * Math.sin(Math.PI * clamp((z - 600) / 8200)) * 8.5;
  };
  return ground.map((height, i) => {
    const km = (i / (COLUMNS - 1)) * (length / 1000);
    const under = crests.find(({ km: crest }) => km - crest > 1 && km - crest < 2.8);
    const z = HEIGHTS.filter(level => height === null || level > height);
    return {
      metres: km * 1000,
      ground: height,
      z,
      rise: z.map(level => rise(km, level)),
      along: z.map(level => (under && strength > 0.15 && level < under.high - 100 ? -push(level) * 0.4 : push(level))),
      humidity: z.map(level => (under && strength > 0.15 && Math.abs(level - under.high - 2300) < 240 ? 96 : 55))
    };
  });
}
