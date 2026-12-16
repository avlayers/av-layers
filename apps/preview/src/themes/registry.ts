import { chart, chartChrome } from './chart';
import { classic, classicChrome } from './classic';
import { slate, slateChrome } from './slate';
import { stone, stoneChrome } from './stone';

/** The launch directory and point card use chrome and airspace colours without map paint. */
export const THEME_PICKER = [stoneChrome, slateChrome, chartChrome, classicChrome] as const;
export type MapTheme = (typeof THEME_PICKER)[number]['id'];
export const MAP_THEMES: readonly MapTheme[] = THEME_PICKER.map(theme => theme.id);
export const DEFAULT_THEME: MapTheme = THEME_PICKER[0].id;

const BY_ID: ReadonlyMap<string, (typeof THEME_PICKER)[number]> = new Map(THEME_PICKER.map(theme => [theme.id, theme]));
const PAINT = { stone, slate, chart, classic };
export const THEME_OPTIONS = /* @__PURE__ */ MAP_THEMES.map(themeOption);

/** Retired theme ids still found in shared links and saved preferences. */
const RETIRED_THEMES: ReadonlyMap<string, MapTheme> = new Map([
  ['alabaster', 'stone'], ['convergence', 'stone'], ['blueprint', 'chart'], ['cockpit', 'chart']
]);

export function isMapTheme(value: string | null | undefined): value is MapTheme {
  return typeof value === 'string' && BY_ID.has(value);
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
  return BY_ID.get(theme) ?? THEME_PICKER[0];
}

export function themeOption(theme: MapTheme) {
  return PAINT[themeChrome(theme).id];
}
