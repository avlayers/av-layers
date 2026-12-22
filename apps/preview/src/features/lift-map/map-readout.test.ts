import { expect, it } from 'vitest';
import type { PinnedBuild } from '@av/client';
import { CLIMB_BANDS, thermalVelocityForNetClimb } from '@av/contracts/units';
import type { NumericReadout } from './lift-map-overlay';
import { formatReadout, readoutHtml } from './map-readout';

const read = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid', coarse = false): NumericReadout =>
  ({ build: {} as PinnedBuild, layer, frame: 'f000', value, status, coarse });

it('gives only the value in display units', () => {
  expect(formatReadout(read('usable-lift-msl', 2100), 'metric')).toBe('2,100 m');
  expect(formatReadout(read('usable-lift-agl', 3200), 'imperial')).toBe('10,499 ft');
  // Climb reads the peak net climb of the w* field, a dash at or below zero.
  const net = (mps: number) => thermalVelocityForNetClimb(mps);
  expect(formatReadout(read('thermal-velocity', net(1.84)), 'metric')).toBe('1.8 m/s');
  expect(formatReadout(read('thermal-velocity', net(1.84)), 'imperial')).toBe('360 ft/min');
  expect(formatReadout(read('thermal-velocity', net(1.84), 'valid', true), 'metric')).toBe('≈1.8 m/s');
  expect([formatReadout(read('thermal-velocity', 0.5), 'metric'), formatReadout(read('thermal-velocity', -0.04), 'metric')]).toEqual(['–', '–']);
  expect(readoutHtml(read('thermal-velocity', net(1.84)), 'metric')).toContain(CLIMB_BANDS[2].color);
  expect(formatReadout(read('usable-lift-msl', 2100, 'valid', true), 'metric')).toBe('≈2,100 m');
  // Convergence on a coarse grid sits well under 0.1 m/s.
  expect(formatReadout(read('bl-convergence', 0.034), 'metric')).toBe('+0.03 m/s');
  expect(formatReadout(read('bl-convergence', null, 'no-lift'), 'metric')).toBe('not evaluated');
  // A block's peak reads `≤` in place of `≈`, never both.
  expect(formatReadout({ ...read('bl-convergence', 0.3, 'valid', true), peak: true }, 'metric')).toBe('≤+0.30 m/s');
  expect(formatReadout(read('bl-convergence', 0.3, 'valid', true), 'metric')).toBe('≈+0.30 m/s');
  expect(formatReadout(read('star-rating', 3.45), 'metric')).toBe('3★');
  expect(formatReadout(read('star-rating', 3.5, 'valid', true), 'imperial')).toBe('≈3.5★');
  expect(formatReadout(read('star-rating', null, 'no-lift'), 'metric')).toBe('hazard');
  // CAPE reads its 25 J/kg step in either unit system, behind the parcel glyph.
  expect([formatReadout(read('cape-jkg', 1312), 'imperial'), formatReadout(read('cape-jkg', 1320, 'valid', true), 'metric')]).toEqual(['1,300 J/kg', '≈1,325 J/kg']);
  expect(readoutHtml(read('cape-jkg', 0), 'metric')).toMatch(/<svg.*<span>0 J\/kg<\/span>$/);
});

it('says why there is no value', () => {
  expect(formatReadout(read('usable-lift-msl', null, 'no-lift'), 'metric')).toBe('no usable lift');
  expect(formatReadout(read('usable-lift-msl', null, 'unavailable'), 'metric')).toBe('unavailable');
  expect(formatReadout(read('thermal-velocity', null, 'outside'), 'metric')).toBe('outside coverage');
  expect(formatReadout(read('thermal-velocity', null), 'metric')).toBe('unavailable');
});

it('shows a hatched star cell as its hazards\' glyphs, hatched until they are known', () => {
  const cell = { ...read('star-rating', null, 'no-lift'), hazardCell: { key: '4,7', lat: -44, lon: 169 } };
  const glyphCount = (html: string) => html.match(/<svg/g)?.length ?? 0;
  const pending = readoutHtml(cell, 'metric', () => null);
  expect(pending).toContain('data-hatch');
  expect(pending).not.toContain('hazard<');
  const known = readoutHtml(cell, 'metric', () => ['storm', 'wind-aloft']);
  expect(known).not.toContain('data-hatch');
  // The Field's star, then one glyph per hazard.
  expect(glyphCount(known)).toBe(3);
  // A coarse cell with hazards among its stars keeps its stars and adds the hatch.
  expect(readoutHtml({ ...read('star-rating', 4, 'valid', true), hazardNearby: true }, 'metric')).toMatch(/≈4<\/span><span class="readout-hazard" data-hatch=""><\/span>$/);
});


it('labels the map height as dry top', () => {
  expect(readoutHtml(read('usable-lift-msl', 3101), 'metric')).toBe('<span class="tol-badge">▲ Dry top</span>3,101 m');
});

it('reads Cloud base to the hundred with its chips, and blue without a height', () => {
  const cloud = (value: number | null, cloudTier: number, hills = false, coarse = false) => readoutHtml({ ...read('surface-lcl-msl', value, 'valid', coarse), cloudTier, hills }, 'metric');
  expect(cloud(2468, 2)).toMatch(/<span>2,500 m<\/span>$/);
  expect(cloud(2468, 3, false, true)).toMatch(/<span>≈2,500 m<\/span><span class="readout-chip">spreads out<\/span>$/);
  expect(cloud(1310, 1)).toContain('<span class="readout-chip">maybe</span>');
  expect(cloud(null, 0)).toMatch(/<span>blue<\/span>$/);
  expect(cloud(1890, 1, true)).toMatch(/<span>1,900 m<\/span><span class="readout-chip">maybe<\/span><span class="readout-chip">base near hilltops<\/span>$/);
  expect(readoutHtml({ ...read('surface-lcl-msl', 1000), cloudTier: 2, hills: false }, 'imperial')).toContain('3,300 ft');
});

it('names the storm under the point from the rain drawn there: its level on native texels, `≈ Storm` on coarse ones', () => {
  const chip = (storm: NumericReadout['storm']) => readoutHtml({ ...read('cape-jkg', 1312), storm }, 'metric').replace(/<svg.*?<\/svg>/g, '');
  expect(chip({ level: 2, coarse: false })).toMatch(/<span class="readout-chip"> Storm<\/span>$/);
  expect(chip({ level: 3, coarse: false })).toMatch(/> Storm, model lightning<\/span>$/);
  expect(chip({ level: 3, coarse: true })).toMatch(/> ≈ Storm<\/span>$/);
  expect(chip(undefined)).not.toContain('Storm');
});

it('shows the storm once on a hazard cell under a bolt: the chip carries it, the badge keeps the other hazards', () => {
  const cell = { ...read('star-rating', null, 'no-lift'), hazardCell: { key: '4,7', lat: -44, lon: 169 }, storm: { level: 3, coarse: false } };
  const html = readoutHtml(cell, 'metric', () => ['storm', 'wind-aloft']);
  // The Field's star, wind aloft, then the chip's bolt.
  expect(html.match(/<svg/g)?.length).toBe(3);
  expect(html).toContain('Storm, model lightning');
});

it('formats Visibility with floored km/m or mi steps, dropping ≥ at the clear-air cap', () => {
  const vis = (value: number, extra: Partial<NumericReadout> = {}) => ({ ...read('visibility', value), ...extra });
  expect(formatReadout(vis(45), 'metric')).toBe('< 100 m');
  expect(formatReadout(vis(950), 'metric')).toBe('900 m');
  expect(formatReadout(vis(1480), 'metric')).toBe('1 km');
  expect(formatReadout(vis(6800), 'metric')).toBe('6 km');
  expect(formatReadout(vis(9600), 'metric')).toBe('9 km');
  expect(formatReadout(vis(12_000), 'metric')).toBe('10+ km');
  expect(formatReadout(vis(2400, { floor: true }), 'metric')).toBe('≥2 km');
  expect(formatReadout(vis(1480, { floor: true }), 'metric')).toBe('≥1 km');
  expect(formatReadout(vis(15_000, { floor: true }), 'metric')).toBe('10+ km');
  expect(formatReadout(vis(50, { floor: true }), 'metric')).toBe('< 100 m');
  expect(formatReadout(vis(100), 'imperial')).toBe('< 0.1 mi');
  expect(formatReadout(vis(805), 'imperial')).toBe('0.5 mi');
  expect(formatReadout(vis(5600), 'imperial')).toBe('3 mi');
  expect(formatReadout(vis(9800), 'imperial')).toBe('6 mi');
  expect(formatReadout(vis(10_000), 'imperial')).toBe('6.2+ mi');
  expect(formatReadout(vis(12_000, { floor: true }), 'imperial')).toBe('6.2+ mi');
});

it('formats Cloud cover as whole percent, prefixing ≈ when coarse', () => {
  expect(formatReadout(read('cloud-cover-total', 64.6), 'metric')).toBe('65%');
  expect(formatReadout(read('cloud-cover-total', 64.6, 'valid', true), 'imperial')).toBe('≈65%');
  expect(formatReadout(read('cloud-cover-total', 0), 'metric')).toBe('0%');
});
