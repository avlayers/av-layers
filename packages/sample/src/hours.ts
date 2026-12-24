/** The invented week in the shape a real point forecast has: levels with temperature, dew point and wind, and the surface values. */
import type { Hour, Level } from '@av/sky';
import { clamp, polar, soft } from '@av/sky/math';
import { dayOf, hourOfDay, type Weather } from './weather.ts';

const KMH = 3.6;
/** What each day adds above the thermals, from yesterday on: cooling at night, a lid (height, °C warmer), wave, sinking air, dryness. */
const EXTRAS = [
  { night: 3, lid: null, wave: 0, sink: 0, dry: 6 },
  { night: 4, lid: null, wave: 0, sink: 0, dry: 5 },
  { night: 1, lid: [2600, 1.2], wave: 1.7, sink: 0, dry: 14 },
  { night: 5, lid: [3700, 2.4], wave: 0, sink: 0, dry: 16 },
  { night: 3, lid: null, wave: 0, sink: 0, dry: 3 },
  { night: 0, lid: null, wave: 0, sink: 0, dry: 9 },
  { night: 2, lid: [2450, 3.2], wave: 0, sink: 0.5, dry: 15 },
  { night: 6, lid: [3100, 1.4], wave: 0, sink: 0, dry: 10 }
] as const;
const ABOVE = [
  60, 140, 260, 400, 560, 740, 940, 1160, 1400, 1660, 1940, 2240, 2560, 2900, 3300, 3800, 4400, 5100, 5900, 6800, 7800
];
/** Thermals have to be worth a turn before they mix the air. */
const RISING = 0.35;
/** Energy that lets cumulus grow into storms, J/kg. */
const GROWS = 800;

/** The hour at local units (x, y). `at` is its epoch ms; `outlook` marks the days only the global model reaches. */
export function sampleHour(weather: Weather, x: number, y: number, t: number, at: number, outlook: boolean): Hour {
  const hour = hourOfDay(t);
  const extra = EXTRAS[clamp(dayOf(t) + 1, 0, 7)]!;
  const ground = Math.round(Math.min(weather.floor(x, y) + 60, weather.ground(x, y)));
  const climb = weather.climb(x, y, t);
  const rising = climb >= RISING;
  const storm = weather.storm(x, y, t);
  const layer = weather.deck(x, y, t);
  const cumulus = weather.cumulus(x, y, t);
  const base = weather.base(x, y, t);
  const top = Math.min(weather.top(x, y, t), cumulus > 0.15 ? base : Infinity);
  const mixed = rising ? top : ground + 100;
  const free = (z: number) =>
    weather.temperature(z, t) +
    (extra.lid && z > ground + 300 ? extra.lid[1] * soft(extra.lid[0], extra.lid[0] + 260, z) : 0);
  const cold = extra.night * (1 - soft(7.4, 10.4, hour)) + extra.night * 0.7 * soft(19, 21, hour);
  const temp = (z: number) =>
    rising && z < mixed ? free(mixed) + 0.0098 * (mixed - z) : free(z) - cold * Math.exp(-(z - ground) / 190);
  const temp2 = temp(ground) + (rising ? 0.9 : 0);
  const dew2 = Math.min(temp2 - 0.4, temp2 - Math.max(0.6, (base - ground) / 125));
  const dew = (z: number): number => {
    const here = temp(z);
    if (layer && layer.cover > 0.3 && z >= layer.base - 5 && z <= layer.top + 5) return here - 0.05;
    if (storm >= 2 && z > base && z < 9000) return here - 0.1;
    if (layer && layer.cover > 0.3 && z < layer.base) return here - Math.max(1.7, (layer.base - z) / 120);
    if (z < Math.max(mixed, base)) return Math.min(here - 0.5, dew2 - 0.0018 * (z - ground));
    return here - 3 - extra.dry * soft(mixed, mixed + 500, z);
  };
  const blow = (z: number) => {
    const [east, south] = weather.wind(x, y, z, t);
    return { u: east / KMH, v: -south / KMH };
  };
  const rise = (z: number): number =>
    storm >= 2 && z > base
      ? 3
      : extra.wave && z > 2700 && z < 6200
        ? extra.wave * Math.sin((Math.PI * (z - 2700)) / 3500) * (0.75 + 0.25 * Math.sin(hour * 0.9))
        : extra.sink && z > mixed + 150
          ? -extra.sink
          : 0;
  const heights = [...ABOVE.map(up => ground + up)];
  if (layer)
    heights.push(...[layer.base - 30, layer.base + 5, layer.top - 5, layer.top + 30].filter(z => z > ground + 20));
  if (extra.lid) heights.push(...[extra.lid[0], extra.lid[0] + 130, extra.lid[0] + 260].filter(z => z > ground + 300));
  const levels: Level[] = heights
    .sort((a, b) => a - b)
    .map(z => ({ z, temp: temp(z), dew: dew(z), ...blow(z), up: rise(z) }));
  const low = layer ? layer.cover : cumulus;
  const high = weather.high(t);
  const surface = blow(ground + 10);
  const speed = Math.hypot(surface.u, surface.v) * 0.8 * KMH;
  const aloft = polar(...(({ u, v }) => [u, v] as const)(blow(ground + 1400))).speed * KMH;
  const gust =
    Math.max(speed * 1.25 + 2.2, speed + 2.4 + 3.1 * climb) +
    0.32 * Math.max(0, aloft - 24) +
    weather.gustFront(x, y, t);
  return {
    at,
    hour,
    span: 1,
    outlook,
    ground,
    pressure: null,
    temp: temp2,
    dew: dew2,
    u: surface.u * 0.8,
    v: surface.v * 0.8,
    gust: outlook ? null : gust / KMH,
    rain: weather.rain(x, y, t),
    storm: storm >= 2 ? storm : 0,
    risks: {
      storm: storm === 1 ? 1 : 0,
      grows: weather.cape(x, y, t) >= GROWS && cumulus > 0.1,
      showers: false,
      wind: 0
    },
    cape: weather.cape(x, y, t),
    /* at the ground, not inside the cloud on launch */
    sight: 1000 * (layer && layer.cover > 0.35 ? Math.max(weather.sight(x, y, t), 9) : weather.sight(x, y, t)),
    cover: { all: Math.max(low, high * 0.8), low, mid: null, high },
    bands: { low: ground + 2400, mid: ground + 6000 },
    lift: {
      top: rising ? top : ground,
      climb,
      base: cumulus > 0.1 || storm >= 2 ? base : null,
      cloudTop: cumulus > 0.1 ? base + (storm >= 2 ? 6000 : 160 + 900 * cumulus) : null,
      clouds: climb < 0.2 ? 'none' : cumulus > 0.55 ? 'spread' : cumulus > 0.1 ? 'cumulus' : 'none'
    },
    levels
  };
}
