/**
 * One invented week over real terrain: wind, lift, cloud, rain and storms at any place, height and hour. It has every kind of day a
 * screen must cope with: a morning deck, foehn, a strong clear day, a day that ends in storms, rain, wind behind a front, a calm one.
 * Positions are local units (from the region's north-west corner), wind is km/h as [east, south], hours count from day 0's midnight.
 */
import { clamp, mix, soft } from '@av/sky/math';
import { latLon, type Relief } from '@av/pilot';
import { ORIGIN, type SampleValleys } from './ground.ts';

type Pair = readonly [number, number];
const RAD = Math.PI / 180;
const WIDTH = 1024;
const HEIGHT = 1516;
const smooth = (a: number, b: number, v: number) => soft(a, b, v);
export const hourOfDay = (t: number): number => ((t % 24) + 24) % 24;
export const dayOf = (t: number): number => Math.floor(t / 24);

/** Wind at 1,000, 2,000, 3,000 and 4,500 m through the week: [hour, …[from, km/h]]. */
const WIND_AT: readonly (readonly [number, ...Pair[]])[] = [
  [-24, [250, 10], [262, 18], [270, 28], [275, 42]],
  [-12, [245, 12], [260, 20], [268, 30], [272, 44]],
  [-2, [240, 6], [258, 12], [268, 20], [278, 32]],
  [0, [235, 4], [258, 8], [268, 15], [280, 28]],
  [12, [230, 3], [250, 6], [262, 12], [275, 25]],
  [18, [220, 3], [240, 7], [258, 13], [270, 24]],
  [24, [190, 5], [195, 20], [195, 34], [205, 48]],
  [33, [175, 12], [185, 38], [190, 56], [205, 76]],
  [39, [172, 14], [185, 42], [190, 60], [206, 82]],
  [45, [190, 8], [200, 26], [205, 42], [215, 60]],
  [51, [300, 4], [300, 9], [295, 15], [290, 28]],
  [60, [330, 3], [322, 5], [312, 9], [300, 20]],
  [66, [320, 3], [312, 5], [300, 10], [290, 20]],
  [72, [240, 4], [240, 8], [240, 14], [245, 28]],
  [84, [215, 5], [228, 10], [235, 17], [240, 34]],
  [90, [250, 10], [250, 20], [250, 32], [250, 48]],
  [96, [290, 14], [300, 26], [305, 40], [310, 60]],
  [108, [295, 16], [305, 30], [308, 44], [312, 64]],
  [114, [300, 13], [308, 26], [312, 38], [318, 54]],
  [120, [340, 5], [350, 9], [350, 15], [340, 24]],
  [132, [40, 3], [30, 5], [10, 8], [350, 16]],
  [144, [30, 4], [20, 9], [15, 14], [10, 26]],
  [156, [25, 5], [18, 9], [12, 14], [10, 28]],
  [168, [20, 4], [20, 10], [15, 16], [10, 28]]
];
const WINDS = WIND_AT.map(([hour, ...levels]) => ({
  hour,
  levels: levels.map(([from, speed]): Pair => [-Math.sin(from * RAD) * speed, Math.cos(from * RAD) * speed])
}));
const HEIGHTS = [1000, 2000, 3000, 4500] as const;

/** Per day from yesterday on: thermal strength, top of lift and cumulus base in the Alps and in the foreland, cumulus cover, valley wind. */
const DAYS = [
  { heat: 0.55, top: [2400, 1900], base: [2250, 1800], cumulus: 0.55, valley: 0.5 },
  { heat: 0.74, top: [2800, 1950], base: [2750, 2050], cumulus: 0.3, valley: 1 },
  { heat: 0.32, top: [2300, 1700], base: [4300, 3900], cumulus: 0.12, valley: 0.1 },
  { heat: 1, top: [3450, 2500], base: [3300, 2550], cumulus: 0.2, valley: 1.08 },
  { heat: 0.88, top: [3100, 2300], base: [2700, 2100], cumulus: 0.4, valley: 0.85 },
  { heat: 0.06, top: [1500, 1150], base: [1350, 1150], cumulus: 1, valley: 0.05 },
  { heat: 0.4, top: [2250, 1700], base: [2450, 1950], cumulus: 0.5, valley: 0.45 },
  { heat: 0.68, top: [2750, 2000], base: [2700, 2050], cumulus: 0.3, valley: 0.85 }
] as const;
/** What earlier runs and the global model said differently, by day from yesterday on: thermals ×, wind ×, storms later by hours, base by metres. */
type Twist = readonly [number, number, number, number];
const SAME: Twist = [1, 1, 0, 0];
const TWISTS: Readonly<Record<string, readonly (Twist | null)[]>> = {
  run1: [null, null, null, [0.98, 1.05, 0, 0], [1, 1, 0.6, 60], [1, 0.95, 0, 0], [1, 1, 0, 0], [1, 2.6, 0, -200]],
  run2: [
    null,
    null,
    [1, 0.9, 0, 0],
    [0.92, 1.2, 0, -100],
    [1, 0.9, 1.6, 100],
    [1, 0.9, 0, 100],
    [1.1, 1.6, 0, 0],
    [0.9, 2.7, 0, -300]
  ],
  run3: [
    null,
    null,
    [1, 0.75, 0, 0],
    [0.85, 1.6, 0, -200],
    [1, 0.8, 2.4, 150],
    [1, 0.7, 0, 200],
    [1.2, 2, 0, 100],
    [1.1, 1.2, 0, 0]
  ],
  run4: [
    null,
    null,
    [1, 0.6, 0, 0],
    [0.8, 2.1, 0, -300],
    [1.05, 0.8, 9, 200],
    [1.2, 0.6, 0, 400],
    [1, 1.4, 0, 100],
    [1, 1, 0, 0]
  ],
  gfs: [
    [1.1, 1.2, 0, 100],
    [0.9, 1.35, 0, -100],
    [1, 0.8, 0, 0],
    [0.85, 1.75, 0, -200],
    [1, 1.2, 9, 150],
    [1, 0.9, 0, 0],
    [0.9, 1.5, 0, 0],
    [1, 1.9, 0, -100]
  ]
};
export type Version = keyof typeof TWISTS | '';

/** A soft random field, for cloud and showers. */
const cell = (i: number, j: number, k: number): number => {
  let n = Math.imul(i, 374761393) + Math.imul(j, 668265263) + Math.imul(k, 1274126177);
  n = Math.imul(n ^ (n >>> 13), 1274126177);
  return ((n ^ (n >>> 16)) >>> 0) / 4294967296;
};
const patch = (x: number, y: number, k: number): number => {
  const i = Math.floor(x);
  const j = Math.floor(y);
  const u = x - i;
  const v = y - j;
  const a = u * u * (3 - 2 * u);
  const b = v * v * (3 - 2 * v);
  return mix(mix(cell(i, j, k), cell(i + 1, j, k), a), mix(cell(i, j + 1, k), cell(i + 1, j + 1, k), a), b);
};
const noise = (x: number, y: number, k: number): number =>
  patch(x, y, k) * 0.55 + patch(x * 2.1 + 7, y * 2.1 + 3, k + 9) * 0.3 + patch(x * 4.3, y * 4.3, k + 17) * 0.15;
const wobble = (x: number, y: number, k: number): number =>
  Math.sin(x * 0.011 + k * 1.7) * 0.5 + Math.sin(y * 0.013 - k * 2.3 + x * 0.006) * 0.5;

const heating = (hour: number): number =>
  hour < 8.4 || hour > 20 ? 0 : Math.sin((Math.PI * (hour - 8.4)) / 11.6) ** 1.15;
const breathing = (hour: number): number =>
  hour > 10 && hour < 20.6
    ? smooth(10, 14.6, hour) * (1 - smooth(17.6, 20.6, hour))
    : -0.2 * (hour <= 10 ? 1 - smooth(8, 10, hour) : smooth(20.6, 22, hour));

interface Deck {
  readonly base: number;
  readonly top: number;
  readonly cover: number;
}

export function createWeather(relief: Relief, valleys: SampleValleys, version: Version = '') {
  const ground = (x: number, y: number): number =>
    relief.at(ORIGIN[0] + clamp(x, 0, WIDTH - 1), ORIGIN[1] + clamp(y, 0, HEIGHT - 1)) ?? 600;
  const lat = (y: number): number => latLon([ORIGIN[0], ORIGIN[1] + y]).lat;
  const alpine = (y: number): number => smooth(47.8, 47.38, lat(y));
  const day = (t: number) => DAYS[clamp(dayOf(t) + 1, 0, 7)]!;
  const twist = (t: number, at: 0 | 1 | 2 | 3): number => (TWISTS[version]?.[dayOf(t) + 1] ?? SAME)[at];

  /* the floor of the valleys on a coarse grid, for how deep a place sits */
  const FW = 64;
  const FH = 95;
  const sx = WIDTH / FW;
  const sy = HEIGHT / FH;
  const low = new Float32Array(FW * FH).fill(9e9);
  const floors = new Float32Array(FW * FH);
  for (let j = 0; j < FH; j++)
    for (let i = 0; i < FW; i++)
      for (let v = 0; v < 6; v++)
        for (let u = 0; u < 6; u++) {
          const k = j * FW + i;
          low[k] = Math.min(low[k]!, ground((i + (u + 0.5) / 6) * sx, (j + (v + 0.5) / 6) * sy));
        }
  for (let j = 0; j < FH; j++)
    for (let i = 0; i < FW; i++) {
      let floor = 9e9;
      for (let v = -2; v <= 2; v++)
        for (let u = -2; u <= 2; u++)
          floor = Math.min(floor, low[clamp(j + v, 0, FH - 1) * FW + clamp(i + u, 0, FW - 1)]!);
      floors[j * FW + i] = floor;
    }
  const floor = (x: number, y: number): number => {
    const a = clamp(x / sx - 0.5, 0, FW - 1.001);
    const b = clamp(y / sy - 0.5, 0, FH - 1.001);
    const i = Math.floor(a);
    const j = Math.floor(b);
    const k = j * FW + i;
    return mix(mix(floors[k]!, floors[k + 1]!, a - i), mix(floors[k + FW]!, floors[k + FW + 1]!, a - i), b - j);
  };

  /** The free wind, before the ground gets in the way. */
  const free = (x: number, y: number, z: number, t: number): Pair => {
    let i = 0;
    while (i < WINDS.length - 2 && WINDS[i + 1]!.hour <= t) i++;
    const A = WINDS[i]!;
    const B = WINDS[i + 1]!;
    const u = clamp((t - A.hour) / (B.hour - A.hour));
    let j = 0;
    while (j < 2 && HEIGHTS[j + 1]! <= z) j++;
    const v = clamp((z - HEIGHTS[j]!) / (HEIGHTS[j + 1]! - HEIGHTS[j]!), -0.35, 1.2);
    const part = (at: 0 | 1) =>
      mix(mix(A.levels[j]![at], A.levels[j + 1]![at], v), mix(B.levels[j]![at], B.levels[j + 1]![at], v), u);
    const a = part(0);
    const b = part(1);
    const d = dayOf(t);
    const turn = wobble(y, x, d + 3) * 0.16;
    /* foehn blows harder at the edge of the Alps than over the plain */
    const k = (d === 1 ? mix(0.42, 1.12, alpine(y)) : 1) * twist(t, 1) * (1 + 0.12 * wobble(x, y, d));
    return [(a * Math.cos(turn) - b * Math.sin(turn)) * k, (a * Math.sin(turn) + b * Math.cos(turn)) * k];
  };
  /** Free wind, plus the day's valley wind, plus the early low-level wind over the plain. */
  const wind = (x: number, y: number, z: number, t: number): Pair => {
    const [a, b] = free(x, y, z, t);
    const hour = hourOfDay(t);
    const up = z - floor(x, y);
    const alps = alpine(y);
    const k =
      clamp(Math.floor((y / HEIGHT) * valleys.h), 0, valleys.h - 1) * valleys.w +
      clamp(Math.floor((x / WIDTH) * valleys.w), 0, valleys.w - 1);
    const axis = (valleys.a[k] ?? 0) * 2 * RAD;
    const strength = Number(valleys.s[k] ?? 0) / 9;
    const valley = 29 * day(t).valley * breathing(hour) * strength * (1 - smooth(350, 1000, up)) * (0.7 + 0.3 * alps);
    const jet =
      (1 - alps) *
      (1 - smooth(8.6, 10.8, hour)) *
      smooth(3, 5, hour) *
      smooth(60, 260, up) *
      (1 - smooth(500, 900, up)) *
      17 *
      (day(t).heat > 0.3 ? 1 : 0.3);
    const shelter = up < 700 ? mix(0.45, 1, smooth(0, 700, up)) : 1;
    return [
      a * shelter + Math.sin(axis) * valley + Math.sin(62 * RAD) * jet,
      b * shelter - Math.cos(axis) * valley - Math.cos(62 * RAD) * jet
    ];
  };

  /** When the storms of day 3 arrive here. */
  const stormAt = (x: number, y: number): number =>
    72 + 15.1 + (x / 1024 - 0.35) * 1.9 - (lat(y) - 47.2) * 0.7 + wobble(x, y, 5) * 0.35 + twist(80, 2);
  const storm = (x: number, y: number, t: number): 0 | 1 | 2 | 3 => {
    if (t < 72 || t > 97) return 0;
    const since = t - stormAt(x, y);
    return since < -2.6 ? 0 : since < -0.8 ? 1 : since < 1.6 ? 3 : since < 3 ? 2 : 0;
  };
  const gustFront = (x: number, y: number, t: number): number => {
    const since = t - stormAt(x, y);
    return t > 72 && t < 97 ? smooth(-1, -0.4, since) * (1 - smooth(1.2, 2.4, since)) * 42 : 0;
  };
  const rain = (x: number, y: number, t: number): number => {
    const level = storm(x, y, t);
    const n = noise(x / 62 - t * 0.9, y / 62 + t * 0.35, 5);
    const d = dayOf(t);
    const hour = hourOfDay(t);
    if (level >= 2) return level === 3 ? 0.6 + 17 * Math.max(0, n - 0.34) : 0.3 + 5 * Math.max(0, n - 0.4);
    if (d === 4) return (hour < 16 ? 1.1 : 0.2) + (hour < 16 ? 4 : 1.6) * n;
    return d === -1 && hour > 14.5 && hour < 19 ? Math.max(0, n - 0.5) * 9 : 0;
  };
  /** Closed layers: the morning deck of day 0 and the rain cloud of day 4. */
  const deck = (x: number, y: number, t: number): Deck | null => {
    const d = dayOf(t);
    const hour = hourOfDay(t);
    if (d === 0 && hour < 10.4)
      return {
        base: 1320 + 25 * hour + 60 * wobble(x, y, 4),
        top: 1880 + 40 * wobble(x, y, 6),
        cover: 1 - smooth(9.1, 10.3, hour + 0.35 * wobble(x, y, 7))
      };
    if (d === 4) return { base: 1050 + 18 * hour + twist(t, 3), top: 4200, cover: 1 };
    if (d === 5 && hour < 8.5) return { base: 1500, top: 2000, cover: 0.8 * (1 - smooth(7, 8.5, hour)) };
    return d === -1 && hour < 9.5 ? { base: 1600, top: 2100, cover: 0.6 } : null;
  };
  const climb = (x: number, y: number, t: number): number => {
    const layer = deck(x, y, t);
    return Math.max(
      0,
      day(t).heat *
        twist(t, 0) *
        heating(hourOfDay(t)) *
        (2.15 + 1.35 * alpine(y)) *
        (1 + 0.1 * wobble(x, y, 1)) *
        (layer ? 1 - 0.85 * layer.cover : 1) *
        (storm(x, y, t) >= 2 ? 0.1 : 1)
    );
  };
  const top = (x: number, y: number, t: number): number => {
    const {
      top: [alps, plain]
    } = day(t);
    const hour = hourOfDay(t);
    const g = ground(x, y);
    const peak = mix(plain, alps, alpine(y)) + 110 * wobble(x, y, 2);
    const grown = smooth(8.8, 14.6, hour) * (1 - 0.55 * smooth(17.8, 20.3, hour));
    return Math.max(climb(x, y, t) > 0.25 ? g + 120 : g, mix(Math.max(floor(x, y) + 250, peak - 1350), peak, grown));
  };
  const base = (x: number, y: number, t: number): number => {
    const {
      base: [alps, plain]
    } = day(t);
    return mix(plain, alps, alpine(y)) - 520 * (1 - smooth(9, 15, hourOfDay(t))) + 90 * wobble(x, y, 8) + twist(t, 3);
  };
  const cumulus = (x: number, y: number, t: number): number =>
    storm(x, y, t) >= 2
      ? 0.95
      : clamp(day(t).cumulus * (0.35 + 0.9 * heating(hourOfDay(t))) * (1 + 0.5 * wobble(x, y, 11)));
  const high = (t: number): number => [0.4, 0.15, 0.75, 0.1, 0.45, 1, 0.35, 0.2][clamp(dayOf(t) + 1, 0, 7)]!;
  const temperature = (z: number, t: number): number =>
    [15, 19, 23, 22, 23, 11, 15, 18][clamp(dayOf(t) + 1, 0, 7)]! -
    4 +
    7 * heating(hourOfDay(t)) * day(t).heat -
    (z - 600) * 0.0068;
  const pressure = (t: number): number => {
    const values = [1016, 1015, 1010, 1019, 1013, 1006, 1016, 1020, 1021];
    const at = clamp((t - 12) / 24 + 1, 0, 7.99);
    const i = Math.floor(at);
    return mix(values[i]!, values[i + 1]!, at - i);
  };
  const cape = (x: number, y: number, t: number): number =>
    Math.max(
      0,
      [500, 320, 260, 480, 1850, 150, 200, 260][clamp(dayOf(t) + 1, 0, 7)]! *
        (0.25 + 0.75 * heating(hourOfDay(t))) *
        (0.75 + 0.45 * alpine(y)) *
        (1 + 0.3 * wobble(x, y, 14)) *
        (storm(x, y, t) >= 2 ? 0.35 : 1)
    );
  /** Kilometres. */
  const sight = (x: number, y: number, t: number): number => {
    const z = ground(x, y);
    const layer = deck(x, y, t);
    const wet = rain(x, y, t);
    const deep = 1 - smooth(150, 600, z - floor(x, y));
    let km =
      [38, 45, 65, 60, 34, 12, 38, 50][clamp(dayOf(t) + 1, 0, 7)]! *
      (1 + 0.2 * wobble(x, y, 15)) *
      (1 - 0.62 * deep * (1 - smooth(7.5, 11, hourOfDay(t))));
    if (wet > 0.1) km = Math.min(km, 24 / (1 + wet * 1.7));
    if (layer && layer.cover > 0.35)
      km = mix(
        km,
        Math.min(km, 0.2 + 3 * (1 - layer.cover)),
        smooth(layer.base - 90, layer.base, z) * (1 - smooth(layer.top, layer.top + 90, z))
      );
    return km;
  };
  return {
    ground,
    floor,
    wind,
    storm,
    gustFront,
    rain,
    deck,
    climb,
    top,
    base,
    cumulus,
    high,
    temperature,
    pressure,
    cape,
    sight,
    alpine,
    noise,
    heat: (t: number) => day(t).heat
  };
}
export type Weather = ReturnType<typeof createWeather>;
