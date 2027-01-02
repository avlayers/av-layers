/** The coloured layers of the map: names, colours and number formats, for the picker, the key, the map and the marks. */
import { XC_MAX_KM } from '@av/feed';
import { MILE, aloftBounds, launchBounds, signed, strainIn, type Spot, type Verdict } from '@av/pilot';
import { UNKNOWN, rises, RULES, verdictOf } from '@av/air';
import { format, heightText, isAbove, limitsNow, render, S, type Assessment, type LayerId } from '@av/state';
import { overLimit, scales, type Scale } from '@av/tokens';
import { isSurfaceDark } from '../paint/look.ts';

interface LayerInfo {
  readonly name: string;
  /** For the picker and the legend, where `name` does not fit. A part of it. */
  readonly short?: string;
  /** Its method is not calibrated yet. */
  readonly isBeta?: true;
  /** `strongest` is that of the field on the map. */
  readonly scale: (strongest: number, isDark?: boolean) => Scale;
  /** For values below zero. */
  readonly below?: (strongest: number) => Scale;
  /** Where the field has the wind at the surface, at the top of the lift without lift. */
  readonly atSurface?: () => Scale;
  /** With the reference of a height, which at `spot` can differ from the map's. */
  readonly unit: (spot?: Spot) => string;
  /** Text of a threshold in the key, and of a value on the map if it differs. */
  readonly step: (v: number) => string;
  /** The threshold in the key, where `step` is too long. */
  readonly tick?: (v: number) => string;
  readonly format?: (v: number) => string;
  /** `format` writes the unit too. */
  readonly hasUnit?: true;
  /** The value at a launch from its own forecast. Without this it is read from the map. */
  readonly at?: (assessment: Assessment, spot: Spot) => string | null;
  /** Also tag the lowest places in view. */
  readonly lows: boolean;
  /** From the served value to the one of the colour scale. */
  readonly tone?: (v: number) => number;
}
export type Colour = Exclude<LayerId, 'call'>;
/** The text where a layer has no lift or no cloud. */
export const NOTHING = '–';
/** Sentinel text for an XC hazard cell on launch marks (qualified so it never contradicts an hourly launch verdict). */
export const xcHazardText = (): string => `${S.xc.window === 'day' ? 'Day' : 'XC'} hazard`;
export const isXcHazard = (text: string): boolean => /^(?:XC|Day) hazard$/.test(text);
const xcStep = (v: number): string =>
  `${Math.round(v / (format().units.distance === 'mi' ? MILE : 1000))}${Math.round(v / 1000) >= XC_MAX_KM ? '+' : ''}`;
const XC_SCALES = [scales.xcMetresLight, scales.xcMetresDark, scales.xcMilesLight, scales.xcMilesDark] as const;

/** A scale in shares of a value, for this value. */
const upTo = (value: number, scale: Scale): Scale => ({ ...scale, steps: scale.steps.map(share => share * value) });
/** The speeds from which a wind on the map is a care, and a no: at launch for the surface, else in the air. */
function boundsOf(
  what: 'wind' | 'gust',
  isAtSurface = S.map.height.kind === 'surface'
): readonly [care: number, no: number] {
  const isAloft = what === 'wind' && !isAtSurface;
  return isAloft ? aloftBounds(limitsNow()) : launchBounds(limitsNow(), what);
}
/** The verdict of a wind on the map. */
export const verdictOnMap = (speed: number, isAtSurface: boolean): Verdict =>
  verdictOf(strainIn(speed, boundsOf('wind', isAtSurface)));
/** A scale of wind: blue up to a care, then the colours of a care and of a no. The blue is always that of the legend. */
function windColours(what: 'wind' | 'gust', isAtSurface?: boolean): Scale {
  const { steps, colors } = upTo(boundsOf(what)[0], scales[what]);
  const [care, no] = boundsOf(what, isAtSurface);
  const blues = steps.filter(step => step < care).length;
  return {
    steps: [...steps.slice(0, blues), care, no],
    colors: [...colors.slice(0, blues), overLimit.care, overLimit.no]
  };
}
/** A scale in round numbers of the unit in use. */
const byHeight = (metres: Scale, feet: Scale) => (): Scale => (format().units.height === 'ft' ? feet : metres);
const textOrNull = <T>(v: T | null | undefined, textOf: (v: T) => string): string | null =>
  v == null ? null : textOf(v);

const top = byHeight(scales.topMetres, scales.topFeet);
const rise = byHeight(scales.riseMetres, scales.riseFeet);
let classicTop: Scale | null = null;
let isLoadingClassic = false;
/** After a failed load of the classic colours, ms. */
const CLASSIC_RETRY_MS = 30_000;
/**
 * The published colours of the classic style, above the sea and above the ground, in either unit. The usual ones stand in while they
 * load. A failed load is not shown and is tried again later (some browsers keep the failure until a reload; the key still matches): they
 * are a look, not a part the app needs.
 */
function classicOrNull(): Scale | null {
  if (!classicTop && !isLoadingClassic) {
    isLoadingClassic = true;
    import('@av/tokens/classic').then(
      module => {
        classicTop = module.classicTop;
        render();
      },
      () =>
        setTimeout(() => {
          isLoadingClassic = false;
        }, CLASSIC_RETRY_MS)
    );
  }
  return classicTop;
}
const topOf = (): Scale => (S.theme === 'classic' && classicOrNull()) || (S.above ? rise : top)();
export const LAYERS: Readonly<Record<Colour, LayerInfo>> = {
  climb: {
    name: 'Thermals',
    lows: false,
    scale: () => scales.climb,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    at: ({ facts }) => textOrNull(facts?.climb, v => format().climb(v))
  },
  top: {
    name: 'Top of lift',
    lows: true,
    scale: topOf,
    unit: spot => `${format().units.height} ${(spot ? isAbove(spot) : S.above) ? 'AGL' : 'MSL'}`,
    step: v => format().height(v),
    tick: v => format().axis(v),
    at: ({ facts }, spot) => {
      if (!facts || facts.climb === null) return null;
      return rises(facts.climb) ? textOrNull(facts.top, v => heightText(v, spot)) : NOTHING;
    }
  },
  base: {
    name: 'Cloud base',
    lows: true,
    scale: byHeight(scales.baseMetres, scales.baseFeet),
    /* no server has it above the ground */
    unit: () => `${format().units.height} MSL`,
    step: v => format().height(v),
    tick: v => format().axis(v),
    at: ({ facts }) => {
      if (!facts) return null;
      if (facts.air.cumulus !== null) return format().height(facts.air.cumulus);
      return facts.hour.lift.clouds === 'none' ? NOTHING : UNKNOWN;
    }
  },
  stars: {
    name: 'Star rating',
    lows: false,
    scale: () => scales.stars,
    unit: () => 'stars',
    step: String,
    format: v => `${(Math.floor(v * 2) / 2).toFixed(1).replace('.0', '')}★`,
    hasUnit: true
  },
  ridge: {
    name: 'Ridge lift',
    isBeta: true,
    lows: false,
    scale: () => scales.ridge,
    unit: () => format().units.climb,
    step: v => format().climb(v),
    format: v => (v > 0 ? format().climb(v) : NOTHING)
  },
  vertical: {
    name: 'Vertical velocity',
    short: 'Vertical',
    isBeta: true,
    lows: true,
    scale: strongest => upTo(strongest, scales.rising),
    below: strongest => upTo(strongest, scales.sinking),
    unit: () => format().units.climb,
    step: v => format().drift(v),
    format: v => signed(v, format().drift)
  },
  xc: {
    name: 'XC reach',
    short: 'XC',
    isBeta: true,
    lows: false,
    scale: (_s, dark = isSurfaceDark()) => XC_SCALES[(format().units.distance === 'mi' ? 2 : 0) + Number(dark)]!,
    unit: () => format().units.distance,
    step: xcStep,
    format: v => (v < 1000 ? NOTHING : xcStep(v))
  },
  speed: {
    name: 'Wind speed',
    lows: true,
    scale: () => windColours('wind'),
    atSurface: () => windColours('wind', true),
    unit: () => format().units.wind,
    step: v => format().wind(v)
  },
  gust: {
    name: 'Gusts',
    lows: true,
    scale: () => windColours('gust'),
    unit: () => format().units.wind,
    step: v => format().gust(v),
    at: ({ facts }) => textOrNull(facts?.gust, v => format().gust(v))
  },
  cape: {
    name: 'CAPE',
    lows: false,
    scale: () => scales.cape,
    unit: () => 'J/kg',
    step: v => String(Math.round(v)),
    format: v => String(Math.round(v / 10) * 10)
  },
  cover: {
    name: 'Cloud cover',
    lows: false,
    scale: () => scales.cover,
    unit: () => '%',
    step: v => String(Math.round(v * 100)),
    format: v => `${Math.round(v * 20) * 5}%`,
    hasUnit: true
  },
  sight: {
    name: 'Visibility',
    isBeta: true,
    lows: false,
    tone: v => RULES.haze - v,
    scale: () => scales.haze,
    unit: () => format().units.distance,
    step: v => `<${format().sight(RULES.haze - v)}`,
    format: v => format().sight(v)
  }
};
/** Coloured layers in the order of the 4×3 picker and legend. */
export const COLOURS = [
  'top',
  'climb',
  'stars',
  'base',
  'ridge',
  'vertical',
  'speed',
  'gust',
  'xc',
  'cape',
  'cover',
  'sight'
] as const satisfies readonly Colour[];
export const toned = (id: Colour, v: number): number => LAYERS[id].tone?.(v) ?? v;
/** A value with its unit, for a place without the legend. */
export function withUnit(id: Colour, text: string, spot?: Spot): string {
  const { unit, hasUnit } = LAYERS[id];
  return hasUnit || text === NOTHING || isXcHazard(text) ? text : `${text} ${unit(spot)}`;
}
/** The same on the map, where a height has its reference only if it is not the selected one. */
export const noteOf = (id: Colour, text: string, spot: Spot): string =>
  withUnit(id, text, spot).replace(S.above ? ' AGL' : ' MSL', '');
