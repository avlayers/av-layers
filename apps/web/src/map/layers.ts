/** The coloured layers of the map: names, colours and number formats, for the picker, the key, the map and the marks. */
import { signed, type Spot } from '@av/pilot';
import { isWet, rises, RULES } from '@av/sky';
import { scales, type Scale } from '@av/tokens';
import type { Assessment } from '../core/assessment.ts';
import { format, heightText } from '../core/format.ts';
import { limitsNow } from '../core/limits.ts';
import { S, type LayerId } from '../core/state.ts';
import { paneView } from '../parts/panes.ts';

interface LayerInfo {
  /** For the picker, and in full for a long press and screen readers. */
  readonly short: string;
  readonly name: string;
  /** `strongest` is that of the field on the map. */
  readonly scale: (strongest: number) => Scale;
  /** For values below zero. */
  readonly below?: (strongest: number) => Scale;
  readonly unit: () => string;
  /** Text of a threshold in the key, and of a value on the map if it differs. */
  readonly step: (v: number) => string;
  readonly format?: (v: number) => string;
  /** The value at a launch from its own forecast. Without this it is read from the map. */
  readonly at?: (assessment: Assessment, spot: Spot) => string | null;
  /** Also tag the lowest places in view. */
  readonly lows: boolean;
  /** From the served value to the one of the colour scale. */
  readonly tone?: (v: number) => number;
}
export type Colour = Exclude<LayerId, 'call'>;

/** A scale in shares of a value, for this value. */
const upTo = (value: number, scale: Scale): Scale => ({ ...scale, steps: scale.steps.map(share => share * value) });
const textOrNull = <T>(v: T | null | undefined, textOf: (v: T) => string): string | null =>
  v == null ? null : textOf(v);

export const LAYERS: Readonly<Record<Colour, LayerInfo>> = {
  climb: {
    short: 'Climb',
    name: 'Climb rate',
    lows: false,
    scale: () => scales.climb,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    at: ({ facts }) => textOrNull(facts?.climb, v => format().climb(v))
  },
  top: {
    short: 'Top',
    name: 'Top of lift',
    lows: true,
    scale: () => scales.top,
    unit: () => format().units.height,
    step: v => format().height(v),
    at: ({ facts }, spot) => {
      if (!facts || facts.climb === null) return null;
      return rises(facts.climb) ? textOrNull(facts.top, v => heightText(v, spot)) : '–';
    }
  },
  base: {
    short: 'Base',
    name: 'Cloud base',
    lows: true,
    scale: () => scales.base,
    unit: () => format().units.height,
    step: v => format().height(v),
    at: ({ facts }, spot) => {
      if (!facts) return null;
      if (facts.air.cumulus !== null) return heightText(facts.air.cumulus, spot);
      return facts.hour.lift.clouds === null ? '?' : '–';
    }
  },
  stars: {
    short: 'Stars',
    name: 'Soaring rating',
    lows: false,
    scale: () => scales.stars,
    unit: () => 'stars',
    step: String,
    format: v => `${(Math.floor(v * 2) / 2).toFixed(1).replace('.0', '')}★`
  },
  ridge: {
    short: 'Ridge',
    name: 'Ridge lift',
    lows: false,
    scale: () => scales.ridge,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    format: v => (v > 0 ? format().climb(v) : '–')
  },
  vertical: {
    short: 'Rising',
    name: 'Rising and sinking air',
    lows: true,
    scale: strongest => upTo(strongest, scales.rising),
    below: strongest => upTo(strongest, scales.sinking),
    unit: () => format().units.climb,
    step: v => format().drift(v),
    format: v => signed(v, format().drift)
  },
  speed: {
    short: 'Speed',
    name: 'Wind speed at a height',
    lows: true,
    scale: () => upTo(limitsNow().wind, scales.wind),
    unit: () => format().units.wind,
    step: v => format().wind(v)
  },
  gust: {
    short: 'Gusts',
    name: 'Gusts near the ground',
    lows: true,
    scale: () => upTo(limitsNow().gust, scales.gust),
    unit: () => format().units.wind,
    step: v => format().wind(v),
    at: ({ facts }) => textOrNull(facts?.gust, v => format().wind(v))
  },
  cape: {
    short: 'CAPE',
    name: 'Storm energy, CAPE',
    lows: false,
    scale: () => scales.cape,
    unit: () => 'J/kg',
    step: v => String(Math.round(v)),
    format: v => String(Math.round(v / 10) * 10)
  },
  rain: {
    short: 'Rain',
    name: 'Rain',
    lows: false,
    scale: () => scales.rain,
    unit: () => 'mm/h',
    step: String,
    format: v => v.toFixed(1),
    at: ({ facts }) => textOrNull(facts?.rain, v => (isWet(v) ? v.toFixed(1) : '–'))
  },
  storm: { short: 'Storm', name: 'Thunderstorms', lows: false, scale: () => scales.cape, unit: () => '', step: String },
  cover: {
    short: 'Cover',
    name: 'Cloud cover',
    lows: false,
    scale: () => scales.cover,
    unit: () => '%',
    step: v => String(Math.round(v * 100)),
    format: v => `${Math.round(v * 20) * 5}%`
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
    short: 'Visibility',
    name: 'Visibility near the ground',
    lows: false,
    tone: v => RULES.haze - v,
    scale: () => scales.haze,
    unit: () => format().units.distance,
    step: v => `<${format().sight(RULES.haze - v)}`,
    format: v => format().sight(v)
  }
};
/** Order in the picker. */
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
/** Those with colours and a legend. */
export type MainColour = Exclude<(typeof MAIN)[number], 'call'>;
export const MAIN_COLOURS: readonly MainColour[] = MAIN.filter(id => id !== 'call');
export const toned = (id: Colour, v: number): number => LAYERS[id].tone?.(v) ?? v;
/** The layer on the map, or null. */
export const shownLayer = (): Colour | null =>
  S.map.hidesLayer || S.map.layer === 'call' || paneView(S.pane)?.hidesColours ? null : S.map.layer;
