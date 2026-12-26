/** Example skies for cases that no recorded day has. Each gives the values that matter; the others are those of an average day. */
import type { Hour, Level, Place } from '../src/hour.ts';

type Knot = readonly [height: number, temp: number, dew: number, u?: number, v?: number, up?: number];
/** Levels every 150 m, interpolated between these points, heights above the ground. */
function column(ground: number, knots: readonly Knot[], step = 150): Level[] {
  const out: Level[] = [];
  for (let a = knots[0][0]; a <= knots.at(-1)![0]; a += step) {
    let i = 0;
    while (i < knots.length - 2 && knots[i + 1][0] < a) i++;
    const p = knots[i];
    const q = knots[i + 1];
    const k = (a - p[0]) / (q[0] - p[0]);
    const at = (n: 1 | 2 | 3 | 4 | 5) => (p[n] ?? 0) + ((q[n] ?? 0) - (p[n] ?? 0)) * k;
    out.push({ z: ground + a, temp: at(1), dew: at(2), u: at(3), v: at(4), up: at(5) });
  }
  return out;
}
/** Levels at these heights above the sea. Without a wind the air is calm. */
export const levelsAt = (...rows: readonly Knot[]): Level[] =>
  rows.map(([z, temp, dew, u = 0, v = 0, up = 0]) => ({ z, temp, dew, u, v, up }));
/** Air that cools by 6.5 °C per km from 15 °C at 500 m, dry except for layers whose dew point is `spread` degrees lower: 0 is cloud, 2 is humid. */
export function airWith(layers: readonly (readonly [lo: number, hi: number, spread?: number])[], top = 9000): Level[] {
  const heights = Array.from({ length: (top - 500) / 50 + 1 }, (_, i) => 500 + i * 50);
  return levelsAt(
    ...heights.map((z): Knot => {
      const temp = 15 - (z - 500) * 0.0065;
      const layer = layers.find(([lo, hi]) => z >= lo && z <= hi);
      return [z, temp, temp - (layer ? (layer[2] ?? 0) : 12)];
    })
  );
}
const FAIR: readonly Knot[] = [
  [60, 21, 9, 1.5, 1],
  [1500, 7.5, 4.5, 3, 2],
  [1800, 7, -4, 4, 2],
  [3500, -4, -20, 7, 3],
  [6500, -26, -45, 12, 5]
];
const NOON = Date.UTC(2026, 6, 14, 10);
export function hour(h: number, more: Partial<Hour> & { knots?: readonly Knot[] } = {}): Hour {
  const { knots = FAIR, ...rest } = more;
  const ground = rest.ground ?? 600;
  const levels = rest.levels ?? column(ground, knots);
  const at = NOON + (h - 12) * 3600e3;
  return {
    at,
    hour: h,
    validAt: at,
    rough: false,
    ground,
    pressure: null,
    temp: knots[0][1] + 1,
    dew: knots[0][2],
    u: knots[0][3] ?? 1.5,
    v: knots[0][4] ?? 1,
    gust: 4,
    rain: 0,
    storm: 0,
    risks: null,
    cape: 0,
    stars: null,
    sight: null,
    cover: { all: 0.2, low: 0.2, mid: 0, high: 0 },
    bands: { low: ground + 2000, mid: ground + 6000 },
    lift: { top: ground + 1500, climb: 1.8, base: ground + 1500, cloudTop: ground + 1900, clouds: 'cumulus' },
    levels,
    ...rest
  };
}
const NONE = { top: null, climb: 0, base: null, cloudTop: null, clouds: 'none' as const };
const hours = (from: number, to: number, make: (h: number) => Hour, step = 1): Hour[] => {
  const o: Hour[] = [];
  for (let h = from; h <= to; h += step) o.push(make(h));
  return o;
};
/** Columns of air with precipitation. */
const WET: Readonly<Record<'freezing-rain' | 'sleet' | 'snow', readonly Knot[]>> = {
  'freezing-rain': [
    [60, -2, -2.4],
    [500, -1.5, -1.6],
    [800, 3.5, 3.2],
    [1700, 1.5, 1.2],
    [2400, -3, -3.2],
    [5500, -24, -24.4]
  ],
  sleet: [
    [60, 1, 0],
    [400, -0.6, -0.8],
    [2500, -9, -9.3],
    [5500, -28, -28.4]
  ],
  snow: [
    [60, -0.5, -2],
    [1200, -8, -8.3],
    [3000, -19, -19.4],
    [5500, -36, -36.8]
  ]
};
const falling = (kind: keyof typeof WET, rate: number) => (h: number) =>
  hour(h, { knots: WET[kind], rain: rate, cover: { all: 1, low: 1, mid: 1, high: 0.4 }, lift: NONE });

/** Cases that the example days do not have: id → name and hours. */
export const EDGES = {
  'freezing-rain': ['Freezing rain', hours(6, 20, falling('freezing-rain', 1.2))],
  sleet: ['Sleet', hours(6, 20, falling('sleet', 0.9))],
  'snow-showers': [
    'Snow showers',
    hours(6, 20, h =>
      h % 3
        ? hour(h, {
            knots: WET.snow,
            rain: 0.7,
            cover: { all: 0.7, low: 0.7, mid: 0.2, high: 0 },
            lift: { top: 1500, climb: 0.9, base: 1300, cloudTop: 3600, clouds: 'cumulus' }
          })
        : hour(h, {
            knots: WET.snow,
            lift: { top: 1500, climb: 0.9, base: 1300, cloudTop: 1700, clouds: 'cumulus' }
          })
    )
  ],
  'dry-lightning': [
    'Dry lightning',
    hours(6, 20, h =>
      hour(h, {
        ground: 1500,
        knots: [
          [60, 33, 2, 3, 0],
          [3000, 4, 0, 6, 2],
          [3300, 2, -1, 7, 2],
          [6000, -18, -24, 10, 4]
        ],
        storm: h >= 15 && h <= 17 ? 1 : 0,
        cape: 600,
        lift: { top: 4400, climb: 3.4, base: 4500, cloudTop: h >= 15 && h <= 17 ? 7800 : 5200, clouds: 'cumulus' }
      })
    )
  ],
  haze: [
    'Haze',
    hours(6, 20, h =>
      hour(h, {
        sight: 3500 + 300 * Math.abs(h - 13),
        knots: [
          [60, 22, 14],
          [900, 14, 11],
          [1100, 17, 2],
          [3500, 1, -14],
          [6000, -16, -32]
        ],
        lift: { top: 1500, climb: 0.9, base: null, cloudTop: null, clouds: 'none' }
      })
    )
  ],
  'high-cloud': [
    'High cloud',
    hours(6, 20, h =>
      hour(h, {
        cover: { all: 0.8, low: 0.05, mid: 0, high: Math.min(0.9, (h - 5) / 9) },
        lift: { top: 1900, climb: Math.max(0, 1.6 - (h - 8) * 0.12), base: null, cloudTop: null, clouds: 'none' }
      })
    )
  ],
  'high-pressure': [
    'High pressure',
    hours(6, 20, h =>
      hour(h, {
        knots: [
          [60, 22 + 3 * Math.sin(((h - 6) / 14) * 3.14), 8, 1, 0],
          [1100, 13, 6, 2, 0],
          [1350, 15.5, -8, 2, 1, -0.45],
          [3500, 3, -22, 4, 2, -0.6],
          [6500, -16, -40, 8, 4, -0.5]
        ],
        cover: { all: 0, low: 0, mid: 0, high: 0 },
        lift: h < 10 ? NONE : { top: 1700, climb: 0.9, base: null, cloudTop: null, clouds: 'none' }
      })
    )
  ],
  spreading: [
    'Spreading cumulus',
    hours(6, 20, h => {
      /* two tenths of the sky at 10, all of it from 15 on */
      const cover = Math.min(1, Math.max(0.05, (h - 9) * 0.17));
      return hour(h, {
        knots: [
          [60, 20, 11, 2, 0],
          [1350, 7.5, 6, 3, 1],
          [1750, 5, 4.7, 3, 1],
          [1900, 8, -6, 4, 1],
          [3500, -3, -22, 6, 2],
          [6500, -25, -46, 10, 4]
        ],
        cover: { all: cover, low: cover, mid: 0, high: 0 },
        lift:
          h < 9 || h > 18
            ? NONE
            : {
                top: 2000,
                climb: 2.4 - cover * 1.7,
                base: 2000,
                cloudTop: 2350,
                clouds: cover > 0.5 ? 'spread' : 'cumulus'
              }
      });
    })
  ],
  outflow: [
    'Storm outflow',
    hours(6, 20, h => {
      const hit = h >= 16;
      const storm = h >= 15 && h <= 17;
      return hour(h, {
        u: hit && h < 19 ? -9 : 1.5,
        v: hit && h < 19 ? -5 : 1,
        temp: hit ? 15 : 25,
        dew: hit ? 13 : 12,
        gust: hit && h < 19 ? 17 : 5,
        storm: storm ? 3 : 0,
        rain: storm ? 6 : 0,
        cape: 1700,
        knots:
          hit && h < 19
            ? [
                [60, 15, 13, -10, -6],
                [500, 13, 11, -8, -5],
                [900, 14, 9, 1, 1],
                [3000, 0, -5, 5, 3],
                [7000, -30, -36, 12, 5]
              ]
            : [
                [60, 25, 12, 1.5, 1],
                [1600, 9, 7, 3, 2],
                [3000, 0, -5, 5, 3],
                [7000, -30, -36, 12, 5]
              ],
        cover: { all: storm ? 1 : 0.3, low: storm ? 0.9 : 0.3, mid: storm ? 1 : 0, high: 0.4 },
        lift: hit ? NONE : { top: 2200, climb: 2.6, base: 2200, cloudTop: 3000 + h * 150, clouds: 'cumulus' }
      });
    })
  ],
  'far-ahead': [
    'Outlook',
    hours(
      6,
      21,
      h =>
        hour(h, {
          rough: true,
          lift: h < 9 ? NONE : { top: 2100, climb: 1.6, base: 2200, cloudTop: 2500, clouds: 'cumulus' }
        }),
      3
    )
  ],
  'no-levels': ['No upper-air data', hours(6, 20, h => hour(h, { levels: [] }))],
  'levels-from-noon': [
    'Upper-air data from noon',
    hours(6, 20, h =>
      h < 12
        ? hour(h, { levels: [], lift: { top: null, climb: null, base: null, cloudTop: null, clouds: null } })
        : hour(h)
    )
  ],
  'no-cloud-data': [
    'No cloud data',
    hours(6, 20, h => hour(h, { cover: { all: null, low: null, mid: null, high: null } }))
  ],
  'no-wind': [
    'No wind data',
    hours(6, 20, h =>
      hour(h, { u: null, v: null, gust: null, levels: column(600, FAIR).map(l => ({ ...l, u: null, v: null })) })
    )
  ],
  'above-the-paper': [
    'Lift above the picture',
    hours(6, 20, h =>
      hour(h, {
        lift: { top: 7800, climb: 4.8, base: null, cloudTop: null, clouds: 'none' },
        knots: [
          [60, 38, 2],
          [6500, -26, -30],
          [8000, -36, -50]
        ]
      })
    )
  ],
  storming: [
    'Storm-force wind',
    hours(6, 20, h =>
      hour(h, {
        u: 15,
        v: 6,
        gust: 27,
        knots: [
          [60, 12, 6, 17, 7],
          [1500, 0, -3, 24, 9],
          [6500, -34, -44, 38, 12]
        ],
        lift: { top: 1300, climb: 0.6, base: null, cloudTop: null, clouds: 'none' }
      })
    )
  ],
  'one-hour': ['A single hour', [hour(13)]],
  empty: ['No hours at all', []]
} satisfies Readonly<Record<string, readonly [string, readonly Hour[]]>>;
/** The hill for all of them: the launch is 700 m above the landing. */
export const hill = (ground: number, more: Partial<Place> = {}): Place => {
  const land = ground + 20;
  const launch = land + 700;
  const front: [number, number][] = [];
  const back: [number, number][] = [];
  for (let i = 0; i <= 40; i++) {
    const u = i / 40;
    front.push([-2600 * (1 - u), land + 700 * Math.max(0, (u - 0.24) / 0.76) ** 1.25]);
  }
  for (let i = 0; i <= 20; i++) back.push([i * 60, launch + 160 * Math.sin((i / 20) * Math.PI * 0.8)]);
  return {
    name: 'Test hill',
    lat: 47.2,
    lon: 11.4,
    kind: 'slope',
    launch,
    landing: land,
    faces: 180,
    front,
    back,
    ...more
  };
};
