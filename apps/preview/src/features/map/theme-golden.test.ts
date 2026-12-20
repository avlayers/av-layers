import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { LIFT_COLORS } from '@av/contracts/layers';
import { compositeBasemapStyle } from './basemap';
import { themeLiftLegendColors } from '../../themes/palette';
import { MAP_THEMES, themeChrome, themeLift, themeOption, type MapTheme } from '../../themes/registry';
import { remapRgbaInPlace } from '../lift-map/palette-ramp';

/**
 * Rendering-level fingerprint of each kept theme: basemap style, channel tokens, palettes,
 * legends and the remapped pixels of a tile that contains every server lift palette colour.
 * Structural refactors must leave it unchanged; regenerate with UPDATE_THEME_GOLDEN=1
 * only for an intended visual change.
 */
const GOLDEN = fileURLToPath(new URL('./theme-golden.json', import.meta.url));

function paletteTile(colors: readonly string[]): Uint8ClampedArray {
  const size = 64, pixels = new Uint8ClampedArray(size * size * 4);
  for (let i = 0; i < size * size; i++) {
    const hex = colors[Math.floor(i / 7) % colors.length]!;
    pixels[i * 4] = Number.parseInt(hex.slice(1, 3), 16);
    pixels[i * 4 + 1] = Number.parseInt(hex.slice(3, 5), 16);
    pixels[i * 4 + 2] = Number.parseInt(hex.slice(5, 7), 16);
    pixels[i * 4 + 3] = i % 11 === 0 ? 0 : 255;
  }
  return pixels;
}

function remapHash(theme: MapTheme): string {
  const pixels = paletteTile(LIFT_COLORS);
  remapRgbaInPlace(pixels, 64, 64, theme);
  return createHash('sha256').update(pixels).digest('hex');
}

function fingerprint(theme: MapTheme): unknown {
  const option = themeOption(theme);
  return {
    darkChrome: option.darkChrome,
    basemap: createHash('sha256').update(JSON.stringify(compositeBasemapStyle(theme))).digest('hex'),
    channels: { cloudContours: option.cloudContours, rainEdge: option.rainEdge, isobar: option.isobar, airspace: [option.basemap.airspaceControl, option.basemap.airspaceNoGo] },
    liftStops: themeOption(theme).liftStops,
    legends: { lift: themeLiftLegendColors(theme), rain: themeOption(theme).rainLegend, cloud: themeOption(theme).cloudLegend },
    remap: { lift: remapHash(theme) }
  };
}

describe('theme golden', () => {
  it.each(MAP_THEMES)('keeps the launch and raster colours aligned with %s', theme => {
    expect(themeOption(theme)).toMatchObject(themeChrome(theme));
    expect(themeOption(theme)).toMatchObject(themeLift(theme));
  });

  it('keeps every kept theme rendering identical', () => {
    const actual = Object.fromEntries(MAP_THEMES.map(theme => [theme, fingerprint(theme)]));
    if (process.env.UPDATE_THEME_GOLDEN === '1') writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });
});
