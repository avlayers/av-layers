/** What can colour the map: name, colours, and how each number is read. One row per layer; the picker, the key, the map and the marks all use it. */
import type { Spot } from '@av/pilot';
import { RULES } from '@av/sky';
import { scales, type Scale } from '@av/tokens';
import { S, type LayerId } from '../core/state.ts';
import { heightText, U, type Look } from '../core/world.ts';

interface LayerInfo {
  /** One word under its picture, and what a finger that waits on it reads. */
  readonly short: string;
  readonly name: string;
  readonly scale: () => Scale;
  /** Colours for values below zero. */
  readonly below?: Scale;
  readonly unit: () => string;
  /** A step in the key, and a number on the map. */
  readonly step: (v: number) => string;
  readonly say?: (v: number) => string;
  /** What the layer says at a launch, where the launch knows better than the map: its own height, its own air. Otherwise the colour under it speaks. */
  readonly at?: (look: Look, spot: Spot) => string | null;
  /** The lowest places in view tell something too. */
  readonly lows: boolean;
  /** Turns the served value into the one the colours count: haze is what is missing to a clear view. */
  readonly tone?: (v: number) => number;
}
export type Colour = Exclude<LayerId, 'call'>;

/** Colour steps as shares of the pilot's own limit. */
const limited = (scale: Scale, limit: number): Scale => ({ ...scale, steps: scale.steps.map(share => share * limit) });
/** A view this long counts as clear, m. */
const CLEAR = 140_000;
const known = <T>(v: T | null | undefined, say: (v: T) => string): string | null => (v == null ? null : say(v));

export const LAYERS: Readonly<Record<Colour, LayerInfo>> = {
  climb: {
    short: 'Climb',
    name: 'Climb rate',
    lows: false,
    scale: () => scales.climb,
    unit: () => U().units.climb,
    step: v => U().climb(v),
    at: ({ facts }) => known(facts?.climb, v => U().climb(v))
  },
  top: {
    short: 'Top',
    name: 'Top of lift',
    lows: true,
    scale: () => scales.top,
    unit: () => U().units.height,
    step: v => U().height(v),
    at: ({ facts }, spot) =>
      facts && known(facts.top, v => ((facts.climb ?? 0) < RULES.climbMin ? '–' : heightText(v, spot)))
  },
  base: {
    short: 'Base',
    name: 'Cloud base',
    lows: true,
    scale: () => scales.base,
    unit: () => U().units.height,
    step: v => U().height(v),
    at: ({ facts }, spot) =>
      facts && known(facts.deck?.lo ?? facts.base ?? -1, v => (v < 0 ? '–' : heightText(v, spot)))
  },
  stars: {
    short: 'Stars',
    name: 'Lift, height and wind in one',
    lows: false,
    scale: () => scales.stars,
    unit: () => 'stars',
    step: String,
    say: v => `${(Math.floor(v * 2) / 2).toFixed(1).replace('.0', '')}★`
  },
  ridge: {
    short: 'Ridge',
    name: 'Ridge lift',
    lows: false,
    scale: () => scales.ridge,
    unit: () => U().units.climb,
    step: v => U().climb(v)
  },
  vertical: {
    short: 'Up, down',
    name: 'Rising and sinking air',
    lows: true,
    scale: () => scales.climb,
    below: scales.sink,
    unit: () => U().units.climb,
    step: v => U().climb(v)
  },
  speed: {
    short: 'Speed',
    name: 'Wind speed at a height',
    lows: true,
    scale: () => limited(scales.wind, S.limits.wind),
    unit: () => U().units.wind,
    step: v => U().wind(v),
    at: ({ facts }) => known(facts?.wind, v => U().wind(v.speed))
  },
  gust: {
    short: 'Gusts',
    name: 'Gusts near the ground',
    lows: true,
    scale: () => limited(scales.gust, S.limits.gust),
    unit: () => U().units.wind,
    step: v => U().wind(v),
    at: ({ facts }) => known(facts?.gust, v => U().wind(v))
  },
  cape: {
    short: 'Storm',
    name: 'Storm energy',
    lows: false,
    scale: () => scales.cape,
    unit: () => 'J/kg',
    step: v => String(Math.round(v)),
    say: v => String(Math.round(v / 10) * 10)
  },
  rain: {
    short: 'Rain',
    name: 'Rain',
    lows: false,
    scale: () => scales.rain,
    unit: () => 'mm/h',
    step: String,
    say: v => v.toFixed(1),
    at: ({ facts }) => known(facts?.rain, v => (v > 0.1 ? v.toFixed(1) : '–'))
  },
  storm: { short: 'Storm', name: 'Thunderstorms', lows: false, scale: () => scales.cape, unit: () => '', step: String },
  cover: {
    short: 'Cover',
    name: 'Cloud cover',
    lows: false,
    scale: () => scales.cover,
    unit: () => '%',
    step: v => String(Math.round(v * 100)),
    say: v => `${Math.round(v * 20) * 5}%`
  },
  'low-cloud': {
    short: 'Low cloud',
    name: 'Low cloud',
    lows: false,
    scale: () => scales.cover,
    unit: () => '%',
    step: v => String(Math.round(v * 100))
  },
  sight: {
    short: 'Haze',
    name: 'How far you can see',
    lows: false,
    tone: v => CLEAR - v,
    scale: () => scales.haze,
    unit: () => U().units.distance,
    step: v => `<${U().sight(CLEAR - v)}`,
    say: v => U().sight(v)
  }
};
/** Main pictures of the picker, in reading order. */
export const MAIN = [
  'call',
  'climb',
  'top',
  'base',
  'stars',
  'ridge',
  'vertical',
  'speed',
  'gust',
  'cape',
  'cover',
  'sight'
] as const satisfies readonly LayerId[];
export const toned = (id: Colour, v: number): number => LAYERS[id].tone?.(v) ?? v;
/** The colour on the map, or null while the map is plain. */
export const shownLayer = (): Colour | null =>
  S.map.bare || S.map.layer === 'call' || S.pane === 'glide' ? null : S.map.layer;
