/** A dry and quiet noon in August over the Stubai valley, at a north-east slope at 1,780 m, and everything a test wants to change about it. */
import type { Hour, Level, Risks } from '@av/sky';
import { call, type Around, type Call } from '../src/call/index.ts';
import { facts, type Fit, type Spot } from '../src/facts.ts';
import { xy } from '../src/geo.ts';
import { kmh, PILOTS, type Limits } from '../src/limits.ts';

const NOON = Date.UTC(2026, 7, 15, 11);
/** The model's own ground, m. */
export const GROUND = 1000;
const HEIGHTS = [1100, 1300, 1500, 1700, 1900, 2100, 2450, 2800, 3300, 4000, 5000, 6000, 7000];
export const QUIET: Risks = { storm: 0, grows: false, showers: false, wind: 0, lowCloud: false };
/** Nothing overhead unless a test says so. */
export const CLEAR: Around = { shut: null };

export const slope = (change: Partial<Spot> = {}): Spot => ({
  id: 'x',
  name: 'Elfer',
  area: '',
  lat: 47.0986,
  lon: 11.3243,
  at: xy(47.0986, 11.3243),
  alt: 1780,
  sectors: [1, 2, 1, 0, 0, 0, 0, 0] as Fit[],
  guessed: false,
  flat: false,
  faces: 45,
  kind: 'launch',
  closed: false,
  ...change
});
/** A tow field, where any wind will do. */
export const field = (change: Partial<Spot> = {}): Spot =>
  slope({ flat: true, faces: null, alt: 1050, sectors: Array<Fit>(8).fill(2), ...change });

/** Wind from a direction, km/h. */
export const blow = (from: number, speed: number) => ({
  u: -Math.sin((from * Math.PI) / 180) * kmh(speed),
  v: -Math.cos((from * Math.PI) / 180) * kmh(speed)
});
interface Winds {
  /** Up to 2,400 m, km/h. */
  readonly from?: number;
  readonly speed?: number;
  /** Above. */
  readonly aloft?: number;
  readonly aloftFrom?: number;
  /** Air so full of water that it is cloud, m above the sea. */
  readonly wet?: readonly (readonly [lo: number, hi: number])[];
}
export function noon({
  from = 45,
  speed = 10,
  aloft = speed,
  aloftFrom = from,
  wet = [],
  ...change
}: Winds & Partial<Hour> = {}): Hour {
  const levels = HEIGHTS.map((z): Level => {
    const temp = 24 - (z - GROUND) * 0.0065;
    const isWet = wet.some(([lo, hi]) => z >= lo && z <= hi);
    const wind = z >= 2400 ? blow(aloftFrom, aloft) : blow(from, speed);
    return { z, temp, dew: isWet ? temp : temp - 18, up: 0, ...wind };
  });
  return {
    at: NOON,
    hour: 13,
    span: 1,
    outlook: false,
    ground: GROUND,
    pressure: 900,
    temp: 24,
    dew: 5,
    ...blow(from, speed),
    gust: kmh(speed * 1.3),
    rain: 0,
    storm: 0,
    risks: QUIET,
    cape: 0,
    sight: 40_000,
    cover: { all: 0, low: 0, mid: 0, high: 0 },
    bands: { low: 3400, mid: 7000 },
    lift: { top: 2900, climb: 2, base: null, cloudTop: null, clouds: 'none' },
    levels,
    ...change
  };
}
interface Judged {
  readonly at?: Spot;
  readonly around?: Around;
  readonly limits?: Limits;
}
export const judge = (hour: Hour, { at = slope(), around = CLEAR, limits = PILOTS.local }: Judged = {}): Call =>
  call(facts(hour, at), at, limits, around);
/** `no in-cloud`, `ok`, `ok? lee-unchecked`: a call in one line. The question mark is the dashed edge. */
export function say(hour: Hour, judged?: Judged): string {
  const { verdict, soft, reason } = judge(hour, judged);
  return [verdict + (soft && verdict !== 'unknown' ? '?' : ''), reason ?? ''].join(' ').trim();
}
