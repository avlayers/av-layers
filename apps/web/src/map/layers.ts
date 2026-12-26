/** The coloured layers of the map: names, colours and number formats, for the picker, the key, the map and the marks. */
import { launchBounds, signed, type Spot } from '@av/pilot';
import { UNKNOWN, rises, RULES } from '@av/sky';
import { overLimit, scales, type Scale } from '@av/tokens';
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
/** A scale of wind: blue up to the limit of the pilot, then the colours of a care and of a no at launch. */
function windColours(what: 'wind' | 'gust'): Scale {
  const [care, no] = launchBounds(limitsNow(), what);
  const { steps, colors } = upTo(care, scales[what]);
  return { steps: [...steps, care, no], colors: [...colors, overLimit.care, overLimit.no] };
}
const textOrNull = <T>(v: T | null | undefined, textOf: (v: T) => string): string | null =>
  v == null ? null : textOf(v);

export const LAYERS: Readonly<Record<Colour, LayerInfo>> = {
  climb: {
    short: 'Thermals',
    name: 'Thermal strength',
    lows: false,
    scale: () => scales.climb,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    at: ({ facts }) => textOrNull(facts?.climb, v => format().climb(v))
  },
  top: {
    short: 'Top of lift',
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
    short: 'Cloud base',
    name: 'Cloud base',
    lows: true,
    scale: () => scales.base,
    unit: () => format().units.height,
    step: v => format().height(v),
    at: ({ facts }, spot) => {
      if (!facts) return null;
      if (facts.air.cumulus !== null) return heightText(facts.air.cumulus, spot);
      return facts.hour.lift.clouds === null ? UNKNOWN : '–';
    }
  },
  stars: {
    short: 'Star rating',
    name: 'Star rating for soaring',
    lows: false,
    scale: () => scales.stars,
    unit: () => 'stars',
    step: String,
    format: v => `${(Math.floor(v * 2) / 2).toFixed(1).replace('.0', '')}★`
  },
  ridge: {
    short: 'Ridge lift',
    name: 'Ridge lift',
    lows: false,
    scale: () => scales.ridge,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    format: v => (v > 0 ? format().climb(v) : '–')
  },
  vertical: {
    short: 'Vertical',
    name: 'Vertical velocity',
    lows: true,
    scale: strongest => upTo(strongest, scales.rising),
    below: strongest => upTo(strongest, scales.sinking),
    unit: () => format().units.climb,
    step: v => format().drift(v),
    format: v => signed(v, format().drift)
  },
  speed: {
    short: 'Wind speed',
    name: 'Wind speed aloft',
    lows: true,
    scale: () => windColours('wind'),
    unit: () => format().units.wind,
    step: v => format().wind(v)
  },
  gust: {
    short: 'Gusts',
    name: 'Surface gusts',
    lows: true,
    scale: () => windColours('gust'),
    unit: () => format().units.wind,
    step: v => format().wind(v),
    at: ({ facts }) => textOrNull(facts?.gust, v => format().wind(v))
  },
  cape: {
    short: 'CAPE',
    name: 'CAPE',
    lows: false,
    scale: () => scales.cape,
    unit: () => 'J/kg',
    step: v => String(Math.round(v)),
    format: v => String(Math.round(v / 10) * 10)
  },
  cover: {
    short: 'Cloud cover',
    name: 'Cloud cover',
    lows: false,
    scale: () => scales.cover,
    unit: () => '%',
    step: v => String(Math.round(v * 100)),
    format: v => `${Math.round(v * 20) * 5}%`
  },
  sight: {
    short: 'Visibility',
    name: 'Surface visibility',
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
export const COLOURS: readonly Colour[] = MAIN.filter(id => id !== 'call');
export const toned = (id: Colour, v: number): number => LAYERS[id].tone?.(v) ?? v;
/** The layer on the map, or null. */
export const shownLayer = (): Colour | null =>
  S.map.hidesLayer || S.map.layer === 'call' || paneView(S.pane)?.hidesColours ? null : S.map.layer;
