import { test } from 'vitest';
import assert from 'node:assert/strict';
import { jump, liftInk, paintNow, RULES, read, shapes, type Zone } from '../src/index.ts';
import { hour, hill } from './make.ts';

/* ---- colours that carry a meaning ---- */
const rgb = (s: string) => (s.match(/\d+/g) ?? []).map(Number);
const light = (c: number[]) =>
  c.reduce((sum, v, i) => {
    const x = v / 255;
    return sum + [0.2126, 0.7152, 0.0722][i] * (x <= 0.04045 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4);
  }, 0);
const contrast = (a: number[], b: number[]) => {
  const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
};
const CLIMBS = [0.3, 0.6, 1, 1.5, 2, 2.5, 3, 3.5, 4, 5, 6, 7];

test('climb numbers can be read on paper and in the dark', () => {
  for (const c of CLIMBS) {
    assert.ok(
      contrast(rgb(liftInk(c)), [255, 255, 255]) >= 4.5,
      `${c} m/s on white: ${contrast(rgb(liftInk(c)), [255, 255, 255]).toFixed(2)}`
    );
    assert.ok(
      contrast(rgb(liftInk(c, true)), [16, 30, 48]) >= 4.5,
      `${c} m/s on dark: ${contrast(rgb(liftInk(c, true)), [16, 30, 48]).toFixed(2)}`
    );
  }
});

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
  assert.match(shapes.rooms(zone(1500, 3000), y, 390, 600, 2600), /M0 150(\.0)?H390/, 'floor at 1500 m');
  assert.match(shapes.rooms(zone(0, 1200), y, 390, 600, 2600), /M0 180(\.0)?H390/, 'ceiling at 1200 m');
  assert.equal(shapes.rooms(zone(4000, 5000), y, 390, 600, 2600), '', 'out of the picture, not drawn');
  assert.equal(shapes.rooms(undefined, y, 390, 600, 2600), '');
  const looks = (['ctl', 'radio', 'nogo', 'danger', 'notice'] as const).map(kind =>
    shapes.rooms(zone(1500, 3000, kind), y, 390, 600, 2600)
  );
  assert.equal(new Set(looks).size, 5, 'every kind looks different');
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
        limits: { wind: 7, gust: 9, land: 7 },
        height,
        speed: v => String(Math.round(v * 3.6)),
        marks: {}
      });
      for (const m of svg.matchAll(
        /<text x="([-\d.]+)"[^>]*font-size="([\d.]+)"[^>]*text-anchor="(\w+)"[^>]*>([^<]*)</g
      )) {
        const x = +m[1];
        const wide = m[4].length * +m[2] * 0.56;
        const left = x - { start: 0, middle: wide / 2, end: wide }[m[3] as 'start' | 'middle' | 'end'];
        assert.ok(
          left >= -1 && left + wide <= W + 1,
          `"${m[4]}" from ${left.toFixed(0)} to ${(left + wide).toFixed(0)}`
        );
      }
    }
});
