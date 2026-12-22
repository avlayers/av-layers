import { themeChrome, type MapTheme } from '../themes/registry';
import type { RgbaStop } from '../themes/theme';
import type { ScalarLayerRecord } from './registry';

export interface Band { readonly from: number; readonly color: string; readonly alpha: number }

/** Hard steps: each band holds its colour up to the next band's edge. */
export function bandStops(bands: readonly Band[], [low, high]: readonly [number, number]): RgbaStop[] {
  const rgba = ({ color, alpha }: Band) => ({ r: parseInt(color.slice(1, 3), 16), g: parseInt(color.slice(3, 5), 16), b: parseInt(color.slice(5, 7), 16), a: alpha });
  return bands.flatMap((band, i) => {
    const to = bands[i + 1]?.from ?? high;
    return [{ at: Math.max(low, band.from), ...rgba(band) }, { at: to - 1e-6, ...rgba(band) }];
  });
}

/**
 * Stars in green, stronger with the rating: faint at ½–1★, most vivid and opaque at 5★; clear below ½ star (night, no
 * thermals). Light themes deepen to forest green, slate brightens to mint. Each band is labelled by its lower edge.
 */
const STAR_EDGES = [0.5, 1.5, 2.5, 3.5, 4.5] as const;
const starBands = (colors: readonly (readonly [string, number])[]): Band[] =>
  [{ from: -Infinity, color: '#000000', alpha: 0 }, ...colors.map(([color, alpha], i) => ({ from: STAR_EDGES[i]!, color, alpha }))];
const STAR_BANDS = starBands([['#A8DDB9', 115], ['#5CC68F', 165], ['#1FA866', 205], ['#008A45', 238], ['#00632F', 252]]);
const STAR_BANDS_DARK = starBands([['#2E6B4E', 110], ['#3E9468', 155], ['#4DBE84', 200], ['#6FE0A2', 232], ['#B4FFD0', 250]]);
const STAR_RANGE = [0, 5] as const, STARS = bandStops(STAR_BANDS, STAR_RANGE), STARS_DARK = bandStops(STAR_BANDS_DARK, STAR_RANGE);
/** Hazard hatch lines: muted brick, quieter than the top stars. */
const HAZARD_LIGHT = [122, 31, 43, 170] as const, HAZARD_DARK = [240, 160, 168, 150] as const;
export const STAR_FIELD = {
  range: STAR_RANGE, stops: { stone: STARS, chart: STARS, classic: STARS, slate: STARS_DARK }, bands: STAR_BANDS,
  bandLabels: ['½', '1½', '2½', '3½', '4½'], veil: { stone: HAZARD_LIGHT, chart: HAZARD_LIGHT, classic: HAZARD_LIGHT, slate: HAZARD_DARK }, veilLabel: 'hazard', hazardShare: true, bandUnit: '★', help: 'Thermal rating, ½–5★'
} as const satisfies ScalarLayerRecord;

export const rgba = ([r, g, b, a]: readonly number[]) => `rgb(${r} ${g} ${b} / ${(a! / 255).toFixed(2)})`;
/** Land each star swatch is blended over, so a faint band looks as it does on the map. */
export const swatchLand = (theme: MapTheme): readonly [number, number, number] => themeChrome(theme).darkChrome ? [44, 50, 58] : [224, 226, 222];

/** A labelled band layer's swatches (stars) in `theme`, each blended over land as on the map, and its hatch over land. */
export function bandSwatches(theme: MapTheme, { stops, bandLabels, veil }: ScalarLayerRecord = STAR_FIELD): { colors: string[]; hatch: string | null } {
  const land = swatchLand(theme), landCss = rgba([...land, 255]);
  // `bandStops` writes two stops per band; the first band is clear.
  const colors = bandLabels!.map((_, i) => {
    const { r, g, b, a } = stops[theme][2 * (i + 1)]!, mix = (c: number, k: number) => Math.round((c * a + land[k]! * (255 - a)) / 255);
    return rgba([mix(r, 0), mix(g, 1), mix(b, 2), 255]);
  });
  const line = veil && rgba(veil[theme]);
  return { colors, hatch: line ? `repeating-linear-gradient(45deg, ${line} 0 1.5px, transparent 1.5px 4px), repeating-linear-gradient(-45deg, ${line} 0 1.5px, transparent 1.5px 4px), ${landCss}` : null };
}

/** Shown stars as the legend writes them: `3½`, `½`, `5`. */
export const starFigure = (stars: number): string => String(stars).replace(/^0(?=\.)/, '').replace('.5', '½');

/** The swatch for an hour's stars: the band colour from ½★, the hazard hatch, or undefined when unrated. */
export function starSwatch(stars: number | 'hazard' | null, { colors, hatch }: { colors: readonly string[]; hatch: string | null }): string | undefined {
  return stars === 'hazard' ? hatch ?? undefined : typeof stars === 'number' && stars >= 0.5 ? colors[Math.min(colors.length - 1, Math.floor(stars + 0.5) - 1)] : undefined;
}
