import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { compositeBasemapStyle } from './basemap';
import { themeLiftLegendColors } from '../../themes/palette';
import { MAP_THEMES, themeChrome, themeLift, themeOption, type MapTheme } from '../../themes/registry';
import { rampLutFor } from '../lift-map/palette-ramp';

/**
 * Rendering-level fingerprint of each kept theme: basemap style, channel tokens, palettes,
 * legends and the numeric lift ramp.
 * Structural refactors must leave it unchanged; regenerate with UPDATE_THEME_GOLDEN=1
 * only for an intended visual change.
 */
const GOLDEN = fileURLToPath(new URL('./theme-golden.json', import.meta.url));

function fingerprint(theme: MapTheme): unknown {
  const option = themeOption(theme);
  return {
    darkChrome: option.darkChrome,
    basemap: createHash('sha256').update(JSON.stringify(compositeBasemapStyle(theme))).digest('hex'),
    channels: { cloudContours: option.cloudContours, rainEdge: option.rainEdge, isobar: option.isobar, airspace: [option.basemap.airspaceControl, option.basemap.airspaceNoGo, option.basemap.airspaceCaution] },
    liftStops: themeOption(theme).liftStops,
    legends: { lift: themeLiftLegendColors(theme), rain: themeOption(theme).rainLegend, cloud: themeOption(theme).cloudLegend },
    liftRamp: createHash('sha256').update(rampLutFor(theme)).digest('hex')
  };
}

describe('theme golden', () => {
  it.each(MAP_THEMES)('keeps the launch and lift colours aligned with %s', theme => {
    expect(themeOption(theme)).toMatchObject(themeChrome(theme));
    expect(themeOption(theme)).toMatchObject(themeLift(theme));
  });

  it('keeps every kept theme rendering identical', () => {
    const actual = Object.fromEntries(MAP_THEMES.map(theme => [theme, fingerprint(theme)]));
    if (process.env.UPDATE_THEME_GOLDEN === '1') writeFileSync(GOLDEN, `${JSON.stringify(actual, null, 2)}\n`);
    expect(JSON.parse(JSON.stringify(actual))).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
  });
});
