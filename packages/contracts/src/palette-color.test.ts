import { describe, expect, it } from 'vitest';
import { LIFT_COLORS, LIFT_EDGES, PALETTES, STATUS_NO_LIFT, STATUS_OUTSIDE, STATUS_UNAVAILABLE, STATUS_VALID, SUPPORT_MASK } from './layers.js';
import { compilePaletteColor, samplePaletteColorInto, samplePaletteValueInto, type PaletteColorMode, type PaletteColorSource } from './palette-color.js';

const TRANSPARENT = [0, 0, 0, 0];
const BLACK = [0, 0, 0, 255];
const WHITE = [255, 255, 255, 255];

function sample(mode: PaletteColorMode, layer: Parameters<typeof samplePaletteColorInto>[1], value: number | null, status = STATUS_VALID, palette: PaletteColorSource = PALETTES.lift): number[] {
  const out = new Uint8Array(4);
  samplePaletteColorInto(compilePaletteColor(palette, mode), layer, value, status, out);
  return [...out];
}

function hex(color: readonly number[]): string {
  const value = color.map(channel => channel.toString(16).padStart(2, '0')).join('');
  return `#${value.endsWith('ff') ? value.slice(0, 6) : value}`;
}

describe('continuous palette colors', () => {
  it('defaults to step and returns exact anchors, first color below range and last color at overflow', () => {
    expect(compilePaletteColor(PALETTES.lift).mode).toBe('step');
    for (const mode of ['step', 'linear-rgb'] as const) {
      expect([-100, 0, 300, 6400, 7000].map(value => hex(sample(mode, 'usable-lift-msl', value))))
        .toEqual([LIFT_COLORS[0], LIFT_COLORS[0], LIFT_COLORS[1], LIFT_COLORS[21], LIFT_COLORS[21]]);
    }
  });

  it('uses palette edges as knots and holds the last color past the final color knot', () => {
    const table = compilePaletteColor(PALETTES.lift, 'linear-rgb');
    expect([table.colorCount, table.edges.length]).toEqual([22, 22]);
    expect([...table.edges]).toEqual(LIFT_EDGES.slice(0, 22));
    expect([sample('step', 'usable-lift-msl', 6399), sample('step', 'usable-lift-msl', 6400), sample('linear-rgb', 'usable-lift-msl', 6700)].map(hex))
      .toEqual([LIFT_COLORS[20], LIFT_COLORS[21], LIFT_COLORS[21]]);
  });

  it('interpolates encoded sRGB channels and clamps the endpoints', () => {
    const table = compilePaletteColor({ edges: [0, 100], colors: ['#000000', '#ffffff'] }, 'linear-rgb');
    const out = new Uint8Array(8).fill(255);
    samplePaletteColorInto(table, 'usable-lift-msl', 50, STATUS_VALID, out, 2);
    expect([...out]).toEqual([255, 255, 128, 128, 128, 255, 255, 255]);
    expect([-10, 150].map(value => sample('linear-rgb', 'usable-lift-msl', value, STATUS_VALID, { edges: [0, 100], colors: ['#000000', '#ffffff'] })))
      .toEqual([BLACK, WHITE]);
  });

  it('writes the custom no-lift color only for layers that support no lift', () => {
    const gray = { ...PALETTES.lift, noLiftColor: '#808080ff' };
    const clearGray = { ...PALETTES.lift, noLiftColor: '#80808000' };
    for (const mode of ['step', 'linear-rgb'] as const) {
      const layers = (['usable-lift-msl', 'usable-lift-agl'] as const).flatMap(layer => [null, 0, 1200, 7000].map(value => [layer, value] as const));
      expect(layers.map(([layer, value]) => sample(mode, layer, value, STATUS_NO_LIFT | SUPPORT_MASK, gray))).toEqual(layers.map(() => [128, 128, 128, 255]));
      expect([sample(mode, 'usable-lift-msl', 1200, STATUS_NO_LIFT, clearGray), sample(mode, 'usable-lift-msl', 1200, STATUS_NO_LIFT)])
        .toEqual([[128, 128, 128, 0], TRANSPARENT]);
    }
  });

  it('keeps unavailable, outside and non-finite values transparent and ignores support bits', () => {
    for (const mode of ['step', 'linear-rgb'] as const) {
      expect([sample(mode, 'usable-lift-msl', 1200, STATUS_UNAVAILABLE | SUPPORT_MASK), sample(mode, 'usable-lift-msl', 1200, STATUS_OUTSIDE | SUPPORT_MASK),
        ...[Number.NaN, Number.POSITIVE_INFINITY, null].map(value => sample(mode, 'usable-lift-msl', value))]).toEqual(Array(5).fill(TRANSPARENT));
      expect(sample(mode, 'usable-lift-msl', 1200, STATUS_VALID | SUPPORT_MASK)).toEqual(sample(mode, 'usable-lift-msl', 1200));
    }
  });

  it('keeps the current lift quantity rules unchanged', () => {
    for (const mode of ['step', 'linear-rgb'] as const) {
      expect([sample(mode, 'usable-lift-agl', 0), sample(mode, 'usable-lift-agl', -1)]).toEqual([TRANSPARENT, TRANSPARENT]);
      expect([sample(mode, 'usable-lift-agl', 0.01), sample(mode, 'usable-lift-msl', -20)].map(hex)).toEqual([LIFT_COLORS[0], LIFT_COLORS[0]]);
    }
  });

  it('validates generic edges, colors, no-lift colors and mode', () => {
    const bw = ['#000000', '#ffffff'];
    for (const [palette, mode] of [
      [{ edges: [0], colors: [] }], [{ edges: [], colors: ['#000000'] }], [{ edges: [0, 1, 2], colors: bw }, 'linear'],
      [{ edges: [0, Number.NaN], colors: ['#000000'] }], [{ edges: [0], colors: bw }], [{ edges: [0], colors: ['red'] }],
      [{ edges: [0], colors: ['#000000'], noLiftColor: '#fff' }], [{ edges: [0, 0], colors: bw }], [{ edges: [0, 2, 1], colors: bw }]
    ] as [PaletteColorSource, PaletteColorMode?][]) expect(() => compilePaletteColor(palette, mode)).toThrow(RangeError);
    expect(hex(sample('step', 'usable-lift-msl', 0, STATUS_VALID, { edges: [0], colors: ['#11223380'], noLiftColor: '#445566cc' }))).toBe('#11223380');
  });

  it('keeps direct value sampling transparent for non-finite values', () => {
    const table = compilePaletteColor({ edges: [0, 100], colors: ['#000000', '#ffffff'] }, 'linear-rgb');
    const colors = [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, -1].map(value => {
      const out = new Uint8Array(4);
      samplePaletteValueInto(table, value, out);
      return [...out];
    });
    expect(colors).toEqual([TRANSPARENT, TRANSPARENT, TRANSPARENT, BLACK]);
  });
});
