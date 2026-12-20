import { expect, it } from 'vitest';
import { fixtureBuild } from '~tests/forecast-fixture';
import { fieldButton } from '../../layers/channels';
import { glyphHtml } from '../../ui/glyphs';
import { reticleParts } from '../lift-map/map-reticle';
import { tileLat } from '../map/mercator';
import { planRasterCrop } from '../sky/raster-crop';
import { readRidge } from './ridge-readout';
import { CLIMB_COLOURS, hatchIndex, HIGHLIGHT, RidgeState, TILE_PX } from './ridge-rules';

const view = planRasterCrop([179.98, -0.01, -179.98, 0.01], 9, { tileSize: TILE_PX })!;
const build = fixtureBuild(), frame = build.manifest.frames[0]!.id;
const lat = (y: number) => tileLat(view.top + y + 0.5, view.worldSize);
const lon = (x: number) => (view.left + x + 0.5) / view.worldSize * 360 - 180;
const image = () => ({ build, frame, view, pixels: new Uint8ClampedArray(view.width * view.height) });

it('reads the native cell under the pointer across world copies without wrapping into the next row', () => {
  const display = image(), x = view.width - 1;
  display.pixels[view.width + x] = CLIMB_COLOURS / 2;
  display.pixels[view.width + x - 1] = hatchIndex(RidgeState.Lee);
  for (const shift of [-360, 0, 360]) {
    expect(readRidge(display, lat(1), lon(x) + shift)).toMatchObject({ build, frame, layer: 'ridge', value: expect.closeTo(128 / 255 * 5) });
    expect(readRidge(display, lat(1), lon(x - 1) + shift)?.value).toBe('lee');
  }
  for (const [i, j] of [[-1, 1], [view.width, 1], [1, -1], [1, view.height]] as const) {
    expect(readRidge(display, lat(j), lon(i))).toBeNull();
  }
});

it('keeps every hatch and its background distinct from climb, including the white highlight', () => {
  const display = image();
  for (const [state, label] of [[RidgeState.TooStrong, 'too strong'], [RidgeState.Lee, 'lee'], [RidgeState.Stable, 'inversion'], [RidgeState.Unknown, 'unknown']] as const) {
    for (const mark of [0, 1]) {
      display.pixels[0] = hatchIndex(state) + mark;
      expect(readRidge(display, lat(0), lon(0))?.value).toBe(label);
    }
  }
  display.pixels[0] = HIGHLIGHT;
  expect(readRidge(display, lat(0), lon(0))?.value).toBe('too strong');
});

it('shares the point card’s unrounded climb only in the pinned climb cell', () => {
  const display = image(), pin = { lat: lat(0), lon: lon(0) };
  display.pixels.set([123, 123, hatchIndex(RidgeState.Lee)]);
  const text = (x: number, mps: number | null, units: 'metric' | 'imperial' = 'imperial') => {
    const reading = readRidge(display, pin.lat, lon(x), pin, mps)!;
    return reticleParts(reading, null, 'surface', units).field.replace(/<[^>]*>/g, '');
  };
  expect(text(0, 2.5)).toContain('490 ft/min');
  expect(text(0, null)).toContain('495 ft/min');
  expect(text(1, 2.5)).toContain('495 ft/min');
  expect(text(2, 2.5)).toContain('lee');
  display.pixels[0] = hatchIndex(RidgeState.Unknown);
  expect(text(0, 2.5)).toContain('unknown');
  display.pixels[0] = CLIMB_COLOURS;
  expect(text(0, 5, 'metric')).toBe('5.0 m/s');
  display.pixels[0] = 3;
  expect(text(0, 0.0495, 'metric')).toBe('0.05 m/s');
});

it('reads net climb once, bounds the saturated bin and preserves the storm chip', () => {
  const display = image();
  const chip = (pixel: number, units: 'metric' | 'imperial') => {
    display.pixels[0] = pixel;
    const reading = readRidge(display, lat(0), lon(0))!;
    return reticleParts({ ...reading, storm: { level: 1, coarse: true } }, null, 'surface', units).field;
  };
  expect(chip(0, 'metric')).toContain('>–<');
  const metric = chip(49, 'metric');
  const glyph = glyphHtml(fieldButton('ridge').glyph!);
  expect(metric).toContain(glyph.slice(glyph.indexOf('>') + 1));
  expect(metric).not.toContain('Ridge');
  expect(metric).toMatch(/>1\.0 m\/s<.*≈ Storm/);
  expect(chip(49, 'imperial')).toContain('195 ft/min');
  expect(chip(CLIMB_COLOURS, 'metric').replace(/<[^>]*>/g, '')).toContain('>4.9 m/s');
  expect(chip(CLIMB_COLOURS, 'imperial').replace(/<[^>]*>/g, '')).toContain('>980 ft/min');
});
