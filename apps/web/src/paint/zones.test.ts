import { expect, it } from 'vitest';
import { unserved, type Airspace } from '@av/feed';
import { airspaceAlong, type Along } from './zones.ts';

const paper = { w: 400, h: 200, x: (metres: number) => metres / 25, y: (z: number) => 200 - z / 20 };
/** A line to the east, 10 km long, 1 px between two places. */
const line = Array.from({ length: 401 }, (_, i): Along => ({ metres: i * 25, at: [i, 0], ground: 500 }));
const sea = (metres: number) => ({ metres, overGround: false });
/** From one pixel to another, and between two altitudes. */
const zone = (from: number, to: number, low: number, high: number, id = 'one'): Airspace => ({
  id,
  name: id,
  kind: 'ctl',
  cls: 'D',
  floor: sea(low),
  ceiling: sea(high),
  rings: [
    [
      [from, -5],
      [to, -5],
      [to, 5],
      [from, 5]
    ]
  ],
  hours: unserved('airspace-hours')
});
const namesOf = (...zones: readonly Airspace[]) =>
  airspaceAlong(line, zones, paper).names.map(({ art, left, right, bottom }) => ({
    id: /zone:(\w+)/.exec(art)![1],
    middle: Math.round((left + right) / 2),
    bottom
  }));

it('an airspace has its name inside, or above or below it where it is too small', () => {
  expect(namesOf(zone(100, 300, 2000, 3000))).toEqual([{ id: 'one', middle: 200, bottom: 100 }]);
  /* the upper edge is at 50 px, and then at the upper edge of the picture */
  expect(namesOf(zone(195, 205, 2000, 3000))).toEqual([{ id: 'one', middle: 200, bottom: 50 }]);
  expect(namesOf(zone(195, 205, 2000, 5000))).toEqual([{ id: 'one', middle: 200, bottom: 117 }]);
  /* beside the edge of the picture the name is in it */
  expect(namesOf(zone(0, 8, 2000, 3000))[0]!.middle).toBeGreaterThan(20);
});
it('a name beside its airspace covers no other one, and is there once', () => {
  const wide = zone(100, 300, 3100, 5000, 'wide');
  expect(namesOf(zone(195, 205, 2000, 3000), wide)).toEqual([
    { id: 'wide', middle: 200, bottom: 45 },
    { id: 'one', middle: 200, bottom: 117 }
  ]);
  const twice = {
    ...zone(100, 106, 2000, 3000),
    rings: [...zone(100, 106, 0, 1).rings, ...zone(200, 212, 0, 1).rings]
  };
  expect(namesOf(twice)).toEqual([{ id: 'one', middle: 206, bottom: 50 }]);
});
