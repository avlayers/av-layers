import { expect, it } from 'vitest';
import { nearestTurn, reticleParts, windArrow } from './map-reticle';
import type { NumericReadout } from './lift-map-overlay';

const reading = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid'): NumericReadout =>
  ({ build: {} as NumericReadout['build'], layer, frame: 'f', value, status, coarse: false });
// From the south-west, 5.3 m/s: 19 km/h.
const southWest = { u: 3.75, v: 3.75 };

it('reads the dry top behind its badge and the wind on its barb colour, with no height at the ground', () => {
  const parts = reticleParts(reading('usable-lift-agl', 2150), southWest, 'surface', 'metric');
  expect(parts.field).toBe('<span class="tol-badge">▲ Dry top</span>2,150 m');
  // 19 km/h is 10 kt: the green barb tier.
  expect(parts.wind).toBe('<span class="tier-pill" style="--swatch-bg:#78ff78;--swatch-ink:#0f172a">19 km/h</span><span>SW</span>');
  expect(parts).toMatchObject({ tag: '', fromDeg: 225, arrow: '#78ff78', calm: false });
});

it('colours a stronger wind by its tier, tags a wind above the ground, and drops the wind and its tag when wind is hidden', () => {
  // From the south-west at 11.3 m/s: 22 kt, the yellow tier.
  expect(reticleParts(null, { u: 8, v: 8 }, 'surface', 'metric')).toMatchObject({ arrow: '#fde047' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'lift', 'metric').tag).toBe('TOL');
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial')).toMatchObject({ tag: '3.3k' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial', undefined, 'msl')).toMatchObject({ tag: '3.3k MSL' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'metric', undefined, 'msl')).toMatchObject({ tag: '1k MSL' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'surface', 'metric', undefined, 'msl')).toMatchObject({ tag: '' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'lift', 'metric', undefined, 'msl')).toMatchObject({ tag: 'TOL' });
  // Top of lift with no lift reads surface wind.
  expect(reticleParts(null, { ...southWest, surface: true }, 'lift', 'metric')).toMatchObject({ tag: 'SFC' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial').wind).toContain('12 mph');
  expect(reticleParts(reading('usable-lift-agl', 2150), null, 'lift', 'metric')).toMatchObject({ wind: '', tag: '', fromDeg: null, arrow: null });
});

it('reads no lift as a zero dry top, gives stars as a star and number, puts climb on its colour, and hides the arrow in calm air', () => {
  expect(reticleParts(reading('usable-lift-agl', null, 'no-lift'), null, 'surface', 'metric').field).toBe('<span class="tol-badge">▲ Dry top</span>0');
  expect(reticleParts(reading('star-rating', 3.4), null, 'surface', 'metric').field).toMatch(/<svg .*<\/svg><span>3<\/span>$/);
  // w* 1.5 m/s peaks near 1.9 m/s net climb, as the Windgram and point card show it, in its Moderate band; w* 0.5 m/s never beats glider sink.
  expect(reticleParts(reading('thermal-velocity', 1.5), null, 'surface', 'metric').field).toContain('<span class="tier-pill" style="--swatch-bg:#f2c12e;--swatch-ink:#0f172a">1.9 m/s</span>');
  expect(reticleParts(reading('thermal-velocity', 0.5), null, 'surface', 'metric').field).toContain('<span class="tier-pill">–</span>');
  expect(reticleParts(null, { u: 0.5, v: 0.5 }, 'surface', 'metric')).toMatchObject({ field: '', fromDeg: 225, calm: true });
});

it('swings the arrow the short way round from its last turn', () => {
  expect(nearestTurn(null, 225)).toBe(225);
  expect(nearestTurn(350, 10)).toBe(370);
  expect(nearestTurn(370, 340)).toBe(340);
  expect(nearestTurn(-20, 180)).toBe(-180);
});

it('projects downwind along a pitched slope without changing the meteorological reading', () => {
  const wind = reticleParts(null, { u: 0, v: 6 }, 'surface', 'metric');
  expect(wind.wind).toContain('>S<');
  for (const rotation of [0, 90, 180]) {
    const angle = rotation * Math.PI / 180;
    const map = {
      getPitch: () => 48, getZoom: () => 12,
      project: ([x, y]: [number, number]) => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: -(x * Math.sin(angle) + y * Math.cos(angle)) / 2 })
    };
    expect(Math.abs(windArrow(map as never, 0, 0, wind.fromDeg!))).toBeCloseTo(rotation);
  }
});
