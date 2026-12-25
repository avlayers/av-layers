/** The picture of an hour shows every cloud the call warns of. */
import { expect, it } from 'vitest';
import { paintNow, read, type Hour } from '../src/index.ts';
import { hill, hour } from './make.ts';

const place = hill(600);
const NONE = { all: 0, low: 0, mid: 0, high: 0 };
const NO_LIFT = { top: null, climb: null, base: null, cloudTop: null, clouds: null } as const;
/** A dry profile, so only `more` brings cloud. */
const dry = (more: Partial<Hour> = {}): Hour => ({
  ...hour(13),
  levels: [600, 1500, 3000, 6000, 9000].map((z, i) => ({ z, temp: 20 - 7 * i, dew: -15 - 9 * i, u: 1, v: 1, up: 0 })),
  cover: NONE,
  lift: NO_LIFT,
  sight: 60_000,
  rain: 0,
  storm: 0,
  ...more
});
const draw = (air: Hour): string =>
  paintNow(read(air), place, {
    id: 'p',
    w: 390,
    h: 250,
    strain: () => 0,
    height: m => String(Math.round(m)),
    speed: v => String(Math.round(v * 3.6)),
    marks: {}
  });

it('has nothing over a clear sky', () => {
  expect(draw(dry())).not.toMatch(/class="(cloud|cloud-layer|fog-bank|hatch)"/);
});
it('puts a launch into the cumulus that begin below it', () => {
  const base = place.launch - 300;
  const lift = { top: base, climb: 1.5, base, cloudTop: place.launch + 600, clouds: 'cumulus' } as const;
  const svg = draw(dry({ lift, cover: { ...NONE, all: 0.4, low: 0.4 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toMatch(/class="pole" data-hidden/);
});
it('covers the sky where the forecast has low cloud and no height for it', () => {
  const svg = draw(dry({ cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toContain('data-grey');
  expect(svg).toContain('>?<');
});
it('hatches the upper edge where the forecast has no cloud cover', () => {
  expect(draw(dry({ cover: { all: null, low: null, mid: null, high: null } }))).toContain('class="hatch"');
});
it('keeps the fog on the landing below a closed layer', () => {
  const levels = dry().levels.map(level => (level.z === 1500 ? { ...level, dew: level.temp } : level));
  const svg = draw(dry({ levels, sight: 200, cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="fog-bank"');
});
