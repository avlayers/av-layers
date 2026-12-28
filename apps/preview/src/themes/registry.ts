import { chart, chartChrome, chartLift } from './chart';
import { classic, classicChrome, classicLift } from './classic';
import { slate, slateChrome, slateLift } from './slate';
import { stone, stoneChrome, stoneLift } from './stone';

/** The launch directory and point card use chrome and airspace colours without map paint. */
export const THEME_PICKER = [stoneChrome, slateChrome, chartChrome, classicChrome] as const;
export type MapTheme = (typeof THEME_PICKER)[number]['id'];
export const MAP_THEMES: readonly MapTheme[] = /* @__PURE__ */ THEME_PICKER.map(theme => theme.id);
export const THEME_STORAGE_KEY = 'preview-theme';
export const DEFAULT_THEME: MapTheme = THEME_PICKER[0].id;

const LIFT = { stone: stoneLift, slate: slateLift, chart: chartLift, classic: classicLift };
const PAINT = { stone, slate, chart, classic };
export const THEME_OPTIONS: readonly ReturnType<typeof themeOption>[] = /* @__PURE__ */ MAP_THEMES.map(themeOption);

/** Retired theme ids still found in shared links and saved preferences. */
const RETIRED_THEMES: ReadonlyMap<string, MapTheme> = new Map([
  ['alabaster', 'stone'], ['convergence', 'stone'], ['blueprint', 'chart'], ['cockpit', 'chart']
]);

function isMapTheme(value: string | null | undefined): value is MapTheme {
  return typeof value === 'string' && THEME_PICKER.some(theme => theme.id === value);
}

/** Reads a theme id from a URL or preference, mapping retired ids to their nearest kept theme. */
export function parseMapTheme(value: string | null | undefined): MapTheme | null {
  if (isMapTheme(value)) return value;
  return value ? RETIRED_THEMES.get(value) ?? null : null;
}

/** The theme `step` places from `theme` in picker order, wrapping at either end. */
export function stepTheme(theme: MapTheme, step: -1 | 1): MapTheme {
  const index = Math.max(0, MAP_THEMES.indexOf(theme));
  return MAP_THEMES[(index + step + MAP_THEMES.length) % MAP_THEMES.length]!;
}

export function themeChrome(theme: MapTheme) {
  return THEME_PICKER.find(option => option.id === theme) ?? THEME_PICKER[0];
}

/** The raster worker reads only the lift ramp and its encoding. */
export function themeLift(theme: MapTheme) {
  return Object.hasOwn(LIFT, theme) ? LIFT[theme] : LIFT[DEFAULT_THEME];
}

export function themeOption(theme: MapTheme) {
  return Object.hasOwn(PAINT, theme) ? PAINT[theme] : PAINT[DEFAULT_THEME];
}
