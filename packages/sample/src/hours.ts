/** The sample weather as hours of a point forecast: levels with temperature, dew point and wind, and surface values. */
import { air as physics, rises, RULES, type Hour, type Level, type WindColumn } from '@av/sky';
import { KMH, smoothstep } from '@av/sky/math';
import { dayAt, hourOfDay, pressureAt } from './weather/days.ts';
import type { Weather } from './weather/index.ts';

/** Heights of the levels above the ground, m. */
const ABOVE = [
  60, 140, 260, 400, 560, 740, 940, 1160, 1400, 1660, 1940, 2240, 2560, 2900, 3300, 3800, 4400, 5100, 5900, 6800, 7800
];
/** Least energy for thunderstorms, J/kg. */
const GROWS = 800;
/** Least cloud cover for cumulus, and for a layer that changes the temperature. */
const SOME_CUMULUS = 0.1;
const CLOSED = 0.3;
/** Cooling of rising air, °C/m. */
const DRY_LAPSE = 0.0098;
/** Difference between the ground and the mixed air during thermals, °C. */
const HEATED = 0.9;
/** Top of the storm clouds, m. */
const STORM_TOP = 9000;
/** Height range of lee waves, m. */
const WAVES = [2700, 6200] as const;

interface Moment {
  /** Units from the north-west corner of the region. */
  readonly x: number;
  readonly y: number;
  readonly t: number;
  /** Epoch ms of `t`. */
  readonly at: number;
  /** A day that only the global model has. */
  readonly rough: boolean;
}
type Place = Pick<Moment, 'x' | 'y' | 't'>;

/** The ground of the model. */
const groundOf = (weather: Weather, { x, y }: Place): number =>
  Math.round(Math.min(weather.floor(x, y) + 60, weather.ground(x, y)));
const windsOver =
  (weather: Weather, { x, y, t }: Place) =>
  (z: number): Pick<Level, 'u' | 'v'> & { readonly u: number; readonly v: number } => {
    const [east, south] = weather.wind(x, y, z, t);
    return { u: east / KMH, v: -south / KMH };
  };
/** The wind 10 m above the ground. */
function lowWind(weather: Weather, place: Place) {
  const { u, v } = windsOver(weather, place)(groundOf(weather, place) + 10);
  return { u: u * 0.8, v: v * 0.8 };
}
/** The pressure at the ground, hPa. */
const pressureOn = (ground: number, t: number): number =>
  (pressureAt(t) * physics.pressureAt(ground)) / physics.pressureAt(0);
/** The winds over a place without the rest of its weather. */
export function sampleWinds(weather: Weather, place: Place): WindColumn {
  const ground = groundOf(weather, place);
  const wind = windsOver(weather, place);
  const levels = ABOVE.map((up): Level => ({ z: ground + up, temp: null, dew: null, up: null, ...wind(ground + up) }));
  return { ground, ...lowWind(weather, place), levels };
}

/** The conditions over a place that determine temperature, humidity and vertical wind. */
function airOver(weather: Weather, { x, y, t }: Place) {
  const climb = weather.climb(x, y, t);
  const cumulus = weather.cumulus(x, y, t);
  const base = weather.base(x, y, t);
  return {
    ground: groundOf(weather, { x, y, t }),
    hour: hourOfDay(t),
    day: dayAt(t),
    climb,
    cumulus,
    base,
    isRising: rises(climb),
    top: Math.min(weather.top(x, y, t), cumulus > 0.15 ? base : Infinity),
    isStormy: weather.storm(x, y, t) >= 2,
    deck: weather.deck(x, y, t)
  };
}
type Air = ReturnType<typeof airOver>;

/** Mixed by thermals, cooled from the ground at night, warmer above an inversion. */
function temperatures(weather: Weather, t: number, { ground, hour, day, isRising, top }: Air): (z: number) => number {
  const { inversion, night } = day;
  const calm = (z: number): number =>
    weather.temperature(z, t) +
    (inversion && z > ground + 300 ? inversion[1] * smoothstep(inversion[0], inversion[0] + 260, z) : 0);
  const cooling = night * (1 - smoothstep(7.4, 10.4, hour)) + night * 0.7 * smoothstep(19, 21, hour);
  return z =>
    isRising && z < top ? calm(top) + DRY_LAPSE * (top - z) : calm(z) - cooling * Math.exp(-(z - ground) / 190);
}
/** Saturated in clouds, drier with height above the thermals. `mixedDew` is the dew point of the mixed air at the ground. */
function dewPoints(air: Air, temp: (z: number) => number, mixedDew: number): (z: number) => number {
  const { ground, day, deck, base, isRising, isStormy, top } = air;
  const mixed = isRising ? top : ground + 100;
  const layer = deck && deck.cover > CLOSED ? deck : null;
  return z => {
    const here = temp(z);
    if (layer && z >= layer.base - 5 && z <= layer.top + 5) return here - 0.05;
    if (isStormy && z > base && z < STORM_TOP) return here - 0.1;
    if (layer && z < layer.base) return here - Math.max(1.7, (layer.base - z) / 120);
    if (z < Math.max(mixed, base)) return Math.min(here - 0.5, mixedDew - 0.0018 * (z - ground));
    return here - 3 - day.dry * smoothstep(mixed, mixed + 500, z);
  };
}
/** Rising and sinking layers, m/s. */
function motionOf({ ground, hour, day, base, isRising, isStormy, top }: Air): (z: number) => number {
  const { wave, sink } = day;
  const [low, high] = WAVES;
  const mixed = isRising ? top : ground + 100;
  return z => {
    if (isStormy && z > base) return 3;
    if (wave && z > low && z < high)
      return wave * Math.sin((Math.PI * (z - low)) / (high - low)) * (0.75 + 0.25 * Math.sin(hour * 0.9));
    return sink && z > mixed + 150 ? -sink : 0;
  };
}
/** Heights of the levels. They are closer together at the edges of cloud layers and inversions. */
function heightsOf({ ground, day, deck }: Air): readonly number[] {
  const edges = deck ? [deck.base - 30, deck.base + 5, deck.top - 5, deck.top + 30] : [];
  const inversion = day.inversion ? [0, 130, 260].map(up => day.inversion![0] + up) : [];
  return [
    ...ABOVE.map(up => ground + up),
    ...edges.filter(z => z > ground + 20),
    ...inversion.filter(z => z > ground + 300)
  ].sort((a, b) => a - b);
}
function liftOf({ ground, climb, cumulus, base, isRising, isStormy, top }: Air): Hour['lift'] {
  const hasCumulus = cumulus > SOME_CUMULUS;
  const tall = isStormy ? 6000 : 160 + 900 * cumulus;
  const kind = cumulus > 0.55 ? 'spread' : 'cumulus';
  return {
    top: isRising ? top : ground,
    climb,
    base: hasCumulus || isStormy ? base : null,
    cloudTop: hasCumulus ? base + tall : null,
    clouds: climb >= RULES.climbCloud && hasCumulus ? kind : 'none'
  };
}

export function sampleHour(weather: Weather, { x, y, t, at, rough }: Moment): Hour {
  const air = airOver(weather, { x, y, t });
  const { ground, day, climb, cumulus, base, deck, isRising } = air;
  const wind = windsOver(weather, { x, y, t });
  const temp = temperatures(weather, t, air);
  const heated = isRising ? HEATED : 0;
  const temp2 = temp(ground) + heated;
  const dew2 = Math.min(temp2 - 0.4, temp2 - Math.max(0.6, (base - ground) / 125));
  const dew = dewPoints(air, temp, dew2 - heated);
  const motion = motionOf(air);
  const levels = heightsOf(air).map((z): Level => ({ z, temp: temp(z), dew: dew(z), ...wind(z), up: motion(z) }));

  const { u, v } = lowWind(weather, { x, y, t });
  const speed = Math.hypot(u, v) * KMH;
  const above = wind(ground + 1400);
  const aloft = Math.hypot(above.u, above.v) * KMH;
  const gust =
    Math.max(speed * 1.25 + 2.2, speed + 2.4 + 3.1 * climb) +
    0.32 * Math.max(0, aloft - 24) +
    weather.gustFront(x, y, t);

  const cape = weather.cape(x, y, t);
  const sight = weather.sight(x, y, t);
  const low = deck ? deck.cover : cumulus;
  return {
    at,
    hour: air.hour,
    validAt: at,
    rough,
    ground,
    pressure: pressureOn(ground, t),
    temp: temp2,
    dew: dew2,
    u,
    v,
    gust: gust / KMH,
    rain: weather.rain(x, y, t),
    storm: weather.storm(x, y, t),
    risks: {
      storm: weather.isStormNear(x, y, t) ? 1 : 0,
      grows: cape >= GROWS && cumulus > SOME_CUMULUS,
      showers: 0,
      gust: 0,
      wind: 0,
      lowCloud: false
    },
    cape,
    stars: weather.stars(x, y, t),
    /* the value at the ground, not in the cloud at launch height */
    sight: 1000 * (deck && deck.cover > 0.35 ? Math.max(sight, 9) : sight),
    cover: { all: Math.max(low, day.high * 0.8), low, mid: null, high: day.high },
    bands: { low: ground + 2400, mid: ground + 6000 },
    lift: liftOf(air),
    levels
  };
}
