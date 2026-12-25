import { expect, it } from 'vitest';
import { typeScale, type TypeSize } from '@av/tokens';
import { jump, paintNow, read, RULES, shapes, type Zone } from '../src/index.ts';
import { hill, hour } from './make.ts';

/* ---- tow line ---- */
it('reports a change in wind above calm ground, but not in steady wind', () => {
  const calm = hour(8, {
    knots: [
      [60, 12, 6, 1, 0],
      [150, 11, 6, 5, 0],
      [300, 11, 6, 9, 0],
      [1500, 4, -2, 10, 0]
    ]
  });
  const steady = hour(13);
  expect(jump(calm, calm.ground)).toBeGreaterThan(RULES.towJump);
  expect(jump(steady, steady.ground)).toBeLessThan(RULES.towJump);
  expect(jump(hour(8, { levels: [], u: null, v: null }), 600)).toBeNull();
});

/* ---- airspace ---- */
it('airspace shows its floor, or its ceiling if it starts at the ground', () => {
  const y = (z: number) => 300 - z / 10;
  const zone = (from: number, to: number, kind: Zone['kind'] = 'ctl'): Zone[] => [{ name: 'Test', from, to, kind }];
  const drawn = (zones: Zone[] | undefined) => shapes.airspace(zones, y, 390, 600, 2600);
  expect(drawn(zone(1500, 3000))).toMatch(/M0 150(\.0)?H390/);
  expect(drawn(zone(0, 1200))).toMatch(/M0 180(\.0)?H390/);
  /* above the picture, and none */
  expect([drawn(zone(4000, 5000)), drawn(undefined)]).toEqual(['', '']);
});

/* ---- numbers ---- */
it('all numbers are inside of the launch picture, in metres and feet', () => {
  const place = hill(600);
  for (const h of [8, 11, 13, 16])
    for (const height of [
      (m: number) => String(Math.round(m)),
      (m: number) => (Math.round((m * 3.28084) / 50) * 50).toLocaleString('en-US')
    ]) {
      const W = 390;
      const svg = paintNow(read(hour(h)), place, {
        id: 'n',
        w: W,
        h: 132,
        strain: () => 0,
        height,
        speed: v => String(Math.round(v * 3.6)),
        marks: {}
      });
      for (const [, tag, at, words] of svg.matchAll(/<text([^>]*) x="([-\d.]+)"[^>]*>([^<]*)</g)) {
        const [, size] = tag.match(/data-size="([^"]+)"/)!;
        const wide = words.length * typeScale[size as TypeSize] * 0.56;
        const share = tag.includes('data-anchor="middle"') ? 0.5 : 0;
        const left = Number(at) - wide * share;
        expect(left, `"${words}" from ${left.toFixed(0)} to ${(left + wide).toFixed(0)}`).toBeGreaterThanOrEqual(-1);
        expect(left + wide, `"${words}" from ${left.toFixed(0)} to ${(left + wide).toFixed(0)}`).toBeLessThanOrEqual(
          W + 1
        );
      }
    }
});
