/** The picture of an hour shows every cloud that the call reports, and its numbers fit in. */
import { expect, it } from 'vitest';
import { typeScale, type TypeSize } from '@av/tokens';
import { hill, hour } from '../../../test/make.ts';
import { paintNow, read, type Hour } from '../../index.ts';

const place = hill(600);
const NONE = { all: 0, low: 0, mid: 0, high: 0 };
const NO_LIFT = { top: null, climb: null, base: null, cloudTop: null, clouds: null } as const;
/** A dry profile, so only `more` adds cloud. */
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
const W = 390;
const draw = (air: Hour, h = 250, height = (metres: number): string => String(Math.round(metres))): string =>
  paintNow(read(air), place, {
    id: 'p',
    w: W,
    h,
    strain: () => 0,
    height,
    speed: v => String(Math.round(v * 3.6)),
    marks: {}
  });

it('has no clouds in a clear sky', () => {
  expect(draw(dry())).not.toMatch(/class="(cloud|cloud-layer|fog-bank|hatch)"/);
});
it('shows a launch in cloud if the cumulus base is below it', () => {
  const base = place.launch - 300;
  const lift = { top: base, climb: 1.5, base, cloudTop: place.launch + 600, clouds: 'cumulus' } as const;
  const svg = draw(dry({ lift, cover: { ...NONE, all: 0.4, low: 0.4 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toMatch(/class="pole" data-hidden/);
});
it('covers the sky if the forecast has low cloud without a height', () => {
  const svg = draw(dry({ cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="cloud-layer"');
  expect(svg).toContain('data-grey');
  expect(svg).toContain('>?<');
});
it('hatches the upper edge if the forecast has no cloud cover', () => {
  expect(draw(dry({ cover: { all: null, low: null, mid: null, high: null } }))).toContain('class="hatch"');
});
it('keeps fog at the landing below a closed layer', () => {
  const levels = dry().levels.map(level => (level.z === 1500 ? { ...level, dew: level.temp } : level));
  const svg = draw(dry({ levels, sight: 200, cover: { ...NONE, all: 1, low: 1 } }));
  expect(svg).toContain('class="fog-bank"');
});
/** The left and the right end of every text, from its size and an average width of a letter. */
const spans = (svg: string): readonly (readonly [words: string, left: number, right: number])[] =>
  [...svg.matchAll(/<text([^>]*) x="([-\d.]+)"[^>]*>([^<]*)</g)].map(([, tag, at, words]) => {
    const [, size] = /data-size="([^"]+)"/.exec(tag)!;
    const wide = words.length * typeScale[size as TypeSize] * 0.56;
    const left = Number(at) - (tag.includes('data-anchor="middle"') ? wide / 2 : 0);
    return [words, left, left + wide];
  });
const FEET = (metres: number): string => (Math.round((metres * 3.28084) / 50) * 50).toLocaleString('en-US');
it.each([8, 11, 13, 16])('has all numbers inside of the picture at %i:00, in metres and in feet', at => {
  const all = [undefined, FEET].flatMap(height => spans(draw(hour(at), 132, height)));
  expect(all.length).toBeGreaterThan(2);
  expect(all.filter(([, left, right]) => left < -1 || right > W + 1)).toEqual([]);
});
