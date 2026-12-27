/**
 * An invented week over real terrain: wind, lift, cloud, rain and thunderstorms at any place, height and hour. It contains every kind of
 * day that the views have to show. Positions are in units from the north-west corner of the region, winds in km/h as [east, south], and
 * hours count from midnight of day 0.
 */
import { clamp, mix, smoothstep } from '@av/sky/math';
import type { SampleValleys } from '../ground.ts';
import { dayAt, dayOf, hourOfDay, twistOn, type Version } from './days.ts';
import { noise, wobble } from './random.ts';
import { alpine, HEIGHT, latitude, WIDTH, type Terrain } from './terrain.ts';
import { along, sum, times, turned, windAloft, type Wind } from './winds.ts';

/** Days with weather of their own. */
const FOEHN = 1;
const STORMS = 3;
const RAIN = 4;
/** Midnight before the storms, the hour they reach the centre of the region, and the end of the last one. */
const STORM_DAY = STORMS * 24;
const STORM_HOUR = 15.1;
const STORMS_OVER = STORM_DAY + 25;
/** From when, relative to its arrival, a storm is near a place, and from when there is dry lightning, h. */
const NEAR_AHEAD = -2.6;
const DRY_AHEAD = -1.6;
/** Valley winds, and the wind over the plain in the early morning, km/h; its direction, degrees. */
const VALLEY_KMH = 29;
const JET_KMH = 17;
const JET_ALONG = 62;
/** Below this climb rate there is no lift, m/s. */
const MIN_CLIMB = 0.25;
/** Thermals go this far above the height at which a glider stops climbing, m. */
const OVERSHOOT = 250;

/** 0 no storm, 1 growing, 2 rain behind the storm, 3 storm. */
type StormLevel = 0 | 1 | 2 | 3;
/** A closed cloud layer. */
interface Deck {
  readonly base: number;
  readonly top: number;
  readonly cover: number;
}
/** Solar heating through the day, 0 to 1. */
const heating = (hour: number): number =>
  hour < 8.4 || hour > 20 ? 0 : Math.sin((Math.PI * (hour - 8.4)) / 11.6) ** 1.15;
/** Valley winds: up the valley by day, 0 to 1, and weakly down at night. */
function breathing(hour: number): number {
  if (hour <= 10) return -0.2 * (1 - smoothstep(8, 10, hour));
  if (hour >= 20.6) return -0.2 * smoothstep(20.6, 22, hour);
  return smoothstep(10, 14.6, hour) * (1 - smoothstep(17.6, 20.6, hour));
}

export class Weather implements Terrain {
  private readonly terrain: Terrain;
  private readonly valleys: SampleValleys;
  private readonly version: Version;
  constructor(terrain: Terrain, valleys: SampleValleys, version: Version = '') {
    this.terrain = terrain;
    this.valleys = valleys;
    this.version = version;
  }
  ground(x: number, y: number): number {
    return this.terrain.ground(x, y);
  }
  floor(x: number, y: number): number {
    return this.terrain.floor(x, y);
  }

  /* ---- wind ---- */
  /** The wind of the week, the valley winds, and the early wind over the plain. */
  wind(x: number, y: number, z: number, t: number): Wind {
    const up = z - this.floor(x, y);
    const hour = hourOfDay(t);
    const { valley, heat } = dayAt(t);
    const alps = alpine(y);
    const { axis, strength } = this.valley(x, y);
    const shelter = mix(0.45, 1, smoothstep(0, 700, up));
    const breeze =
      VALLEY_KMH * valley * breathing(hour) * strength * (1 - smoothstep(400, 1250, up)) * (0.7 + 0.3 * alps);
    const early = smoothstep(3, 5, hour) * (1 - smoothstep(8.6, 10.8, hour));
    const low = smoothstep(60, 260, up) * (1 - smoothstep(500, 900, up));
    const jet = JET_KMH * (heat > 0.3 ? 1 : 0.3) * (1 - alps) * early * low;
    return sum(times(this.free(x, y, z, t), shelter), along(axis, breeze), along(JET_ALONG, jet));
  }
  /** Without the effect of the terrain. */
  private free(x: number, y: number, z: number, t: number): Wind {
    const day = dayOf(t);
    /* foehn is stronger at the edge of the Alps than over the plain */
    const foehn = day === FOEHN ? mix(0.42, 1.12, alpine(y)) : 1;
    const strength = foehn * twistOn(this.version, day).wind * (1 + 0.12 * wobble(x, y, day));
    return times(turned(windAloft(z, t), wobble(y, x, day + 3) * 0.16), strength);
  }
  /** Direction of the valley, degrees, and strength of its wind. */
  private valley(x: number, y: number): { readonly axis: number; readonly strength: number } {
    const { w, h, a, s } = this.valleys;
    const column = clamp(Math.floor((x / WIDTH) * w), 0, w - 1);
    const row = clamp(Math.floor((y / HEIGHT) * h), 0, h - 1);
    const at = row * w + column;
    return { axis: (a[at] ?? 0) * 2, strength: Number(s[at] ?? 0) / 9 };
  }

  /* ---- storms and rain ---- */
  /** Hours since the storms reached this place. */
  private sinceStorm(x: number, y: number, t: number): number {
    const { later } = twistOn(this.version, STORMS);
    const way = (x / WIDTH - 0.35) * 1.9 - (latitude(y) - 47.2) * 0.7 + wobble(x, y, 5) * 0.35;
    return t - (STORM_DAY + STORM_HOUR + way + later);
  }
  storm(x: number, y: number, t: number): StormLevel {
    if (t < STORM_DAY || t > STORMS_OVER) return 0;
    const since = this.sinceStorm(x, y, t);
    if (since < DRY_AHEAD || since >= 3) return 0;
    if (since < -0.8) return 1;
    return since < 1.6 ? 3 : 2;
  }
  /** The storm is near, but not here yet. */
  isStormNear(x: number, y: number, t: number): boolean {
    if (t < STORM_DAY || t > STORMS_OVER) return false;
    const since = this.sinceStorm(x, y, t);
    return since >= NEAR_AHEAD && since < DRY_AHEAD;
  }
  /** Additional gusts at the gust front, km/h. */
  gustFront(x: number, y: number, t: number): number {
    if (t <= STORM_DAY || t >= STORMS_OVER) return 0;
    const since = this.sinceStorm(x, y, t);
    return smoothstep(-1, -0.4, since) * (1 - smoothstep(1.2, 2.4, since)) * 42;
  }
  /** mm/h. */
  rain(x: number, y: number, t: number): number {
    const level = this.storm(x, y, t);
    const wet = noise(x / 62 - t * 0.9, y / 62 + t * 0.35, 5);
    const day = dayOf(t);
    const hour = hourOfDay(t);
    if (level === 3) return 0.6 + 17 * Math.max(0, wet - 0.34);
    if (level === 2) return 0.3 + 5 * Math.max(0, wet - 0.4);
    if (day === RAIN) return hour < 16 ? 1.1 + 4 * wet : 0.2 + 1.6 * wet;
    const isShower = day === -1 && hour > 14.5 && hour < 19;
    return isShower ? Math.max(0, wet - 0.5) * 9 : 0;
  }
  /** Star rating, 0 to 4.7. */
  stars(x: number, y: number, t: number): number {
    const climb = this.climb(x, y, t);
    if (this.storm(x, y, t) || climb < 0.3) return 0;
    const room = clamp((this.top(x, y, t) - this.ground(x, y)) / 2300);
    return (Math.min(1, climb / 3.4) * 0.6 + room * 0.4) * 4.7;
  }
  /** Energy for thunderstorms, J/kg. */
  cape(x: number, y: number, t: number): number {
    const spent = this.storm(x, y, t) >= 2 ? 0.35 : 1;
    const heat = 0.25 + 0.75 * heating(hourOfDay(t));
    return Math.max(0, dayAt(t).cape * heat * (0.75 + 0.45 * alpine(y)) * (1 + 0.3 * wobble(x, y, 14)) * spent);
  }

  /* ---- cloud ---- */
  /** Closed layers: low cloud in the morning, and the clouds of the rainy day. */
  deck(x: number, y: number, t: number): Deck | null {
    const day = dayOf(t);
    const hour = hourOfDay(t);
    if (day === 0 && hour < 10.4)
      return {
        base: 1320 + 25 * hour + 60 * wobble(x, y, 4),
        top: 1880 + 40 * wobble(x, y, 6),
        cover: 1 - smoothstep(9.1, 10.3, hour + 0.35 * wobble(x, y, 7))
      };
    if (day === RAIN) return { base: 1050 + 18 * hour + twistOn(this.version, day).base, top: 4200, cover: 1 };
    if (day === 5 && hour < 8.5) return { base: 1500, top: 2000, cover: 0.8 * (1 - smoothstep(7, 8.5, hour)) };
    return day === -1 && hour < 9.5 ? { base: 1600, top: 2100, cover: 0.6 } : null;
  }
  /** Cumulus base, m. */
  base(x: number, y: number, t: number): number {
    const [alps, plain] = dayAt(t).base;
    const morning = 520 * (1 - smoothstep(9, 15, hourOfDay(t)));
    return mix(plain, alps, alpine(y)) - morning + 90 * wobble(x, y, 8) + twistOn(this.version, dayOf(t)).base;
  }
  /** Cumulus cover, 0 to 1. There is none before the thermals reach its base. */
  cumulus(x: number, y: number, t: number): number {
    if (this.storm(x, y, t) >= 2) return 0.95;
    if (this.top(x, y, t) + OVERSHOOT < this.base(x, y, t)) return 0;
    return clamp(dayAt(t).cumulus * (0.35 + 0.9 * heating(hourOfDay(t))) * (1 + 0.5 * wobble(x, y, 11)));
  }

  /* ---- lift ---- */
  /** m/s. */
  climb(x: number, y: number, t: number): number {
    const deck = this.deck(x, y, t);
    const shade = deck ? 1 - 0.85 * deck.cover : 1;
    const spent = this.storm(x, y, t) >= 2 ? 0.1 : 1;
    const heat = dayAt(t).heat * twistOn(this.version, dayOf(t)).heat * heating(hourOfDay(t));
    return Math.max(0, heat * (2.15 + 1.35 * alpine(y)) * (1 + 0.1 * wobble(x, y, 1)) * shade * spent);
  }
  /** Top of the lift, m. */
  top(x: number, y: number, t: number): number {
    const [alps, plain] = dayAt(t).top;
    const hour = hourOfDay(t);
    const ground = this.ground(x, y);
    const peak = mix(plain, alps, alpine(y)) + 110 * wobble(x, y, 2);
    const grown = smoothstep(8.8, 14.6, hour) * (1 - 0.55 * smoothstep(17.8, 20.3, hour));
    const min = this.climb(x, y, t) > MIN_CLIMB ? ground + 120 : ground;
    return Math.max(min, mix(Math.max(this.floor(x, y) + 250, peak - 1350), peak, grown));
  }

  /* ---- air ---- */
  /** Temperature at a height, °C. */
  temperature(z: number, t: number): number {
    const { warm, heat } = dayAt(t);
    return warm - 4 + 7 * heating(hourOfDay(t)) * heat - (z - 600) * 0.0068;
  }
  /** Visibility, km. */
  sight(x: number, y: number, t: number): number {
    const z = this.ground(x, y);
    const deck = this.deck(x, y, t);
    const rain = this.rain(x, y, t);
    const deep = 1 - smoothstep(150, 600, z - this.floor(x, y));
    const haze = 0.62 * deep * (1 - smoothstep(7.5, 11, hourOfDay(t)));
    const dry = dayAt(t).sight * (1 + 0.2 * wobble(x, y, 15)) * (1 - haze);
    const km = rain > 0.1 ? Math.min(dry, 24 / (1 + rain * 1.7)) : dry;
    if (!deck || deck.cover <= 0.35) return km;
    const inside = smoothstep(deck.base - 90, deck.base, z) * (1 - smoothstep(deck.top, deck.top + 90, z));
    return mix(km, Math.min(km, 0.2 + 3 * (1 - deck.cover)), inside);
  }
}
