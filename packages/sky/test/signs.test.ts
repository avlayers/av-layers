import assert from 'node:assert/strict';
import { test } from 'vitest';
import { typeScale, type TypeSize } from '@av/tokens';
import { jump, paintNow, read, RULES, shapes, type Zone } from '../src/index.ts';
import { hill, hour } from './make.ts';

/* ---- a tow line ---- */
test('calm ground under strong wind is a jump, steady wind is not', () => {
  const calm = hour(8, {
    knots: [
      [60, 12, 6, 1, 0],
      [150, 11, 6, 5, 0],
      [300, 11, 6, 9, 0],
      [1500, 4, -2, 10, 0]
    ]
  });
  const j = jump(calm, calm.ground);
  assert.ok(j !== null && j > RULES.towJump, `jump ${j}`);
  const flat = jump(hour(13), hour(13).ground);
  assert.ok(flat !== null && flat < RULES.towJump, `steady day ${flat}`);
  assert.equal(jump(hour(8, { levels: [], u: null, v: null }), 600), null, 'no wind, no claim');
});

/* ---- airspace ---- */
test('airspace shows its floor, or its ceiling when it starts at the ground', () => {
  const y = (z: number) => 300 - z / 10;
  const zone = (from: number, to: number, kind: Zone['kind'] = 'ctl'): Zone[] => [{ name: 'Test', from, to, kind }];
  assert.match(shapes.airspace(zone(1500, 3000), y, 390, 600, 2600), /M0 150(\.0)?H390/, 'floor at 1500 m');
  assert.match(shapes.airspace(zone(0, 1200), y, 390, 600, 2600), /M0 180(\.0)?H390/, 'ceiling at 1200 m');
  assert.equal(shapes.airspace(zone(4000, 5000), y, 390, 600, 2600), '', 'out of the picture, not drawn');
  assert.equal(shapes.airspace(undefined, y, 390, 600, 2600), '');
});

/* ---- numbers stay inside, whatever the unit ---- */
test('no number leaves the launch picture, in metres or feet', () => {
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
        assert.ok(
          left >= -1 && left + wide <= W + 1,
          `"${words}" from ${left.toFixed(0)} to ${(left + wide).toFixed(0)}`
        );
      }
    }
});
