import { expect, it } from 'vitest';
import { unserved, type Airspace } from '@av/feed';
import { limitText, zoneChip, zoneWords } from '@av/charts';
import { limitsOver, meetsGround, type Bound } from '@av/pilot';
import { format } from '@av/state';
import { wordsOf } from '../map/zonenames.ts';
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
  airspaceAlong(line, zones, paper).names.map(({ hit, left, right, bottom }) => ({
    id: /zone:(\w+)/.exec('act' in hit ? hit.act : '')![1],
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

const bounded = (floor: Bound, ceiling: Bound, cls = 'D', name = 'LTA 3 ALPES'): Airspace => ({
  ...zone(100, 300, floor.metres, ceiling.metres, 'fl'),
  name,
  cls,
  floor,
  ceiling
});

it('writes flight levels as published, without MSL, while keeping conservative check limits', () => {
  const flZone = bounded(
    { metres: 3080, overGround: false, level: 125 },
    { metres: 6740, overGround: false, level: 195 }
  );
  const groundToFl = bounded(
    { metres: 0, overGround: true },
    { metres: 6740, overGround: false, level: 195 },
    'TMZ',
    'TMZ BASSANO'
  );
  const room = limitsOver(flZone, 500);

  expect(limitText(format(), flZone.floor, room[0])).toBe('FL 125');
  expect(limitText(format(), flZone.ceiling, room[1])).toBe('FL 195');
  expect(wordsOf(flZone)).toBe('D FL 125');
  expect(wordsOf(groundToFl)).toBe('TMZ to FL 195');
  expect(zoneWords(format(), flZone, room, false)).toBe('D FL 125');
  expect(zoneWords(format(), flZone, room, false, true)).toBe('D FL 125');
  expect(zoneWords(format(), flZone, room, true)).toBe('D to FL 195');
  expect(zoneWords(format(), flZone, room, true, true)).toBe('D to FL 195');
  expect(zoneWords(format(), groundToFl, limitsOver(groundToFl, 500), true, true)).toBe('TMZ to FL 195');

  const floorChip = zoneChip(format(), flZone, room, false, '');
  const ceilingChip = zoneChip(format(), flZone, room, true, '');
  expect(floorChip).toContain('data-hold="LTA 3 ALPES, from FL 125"');
  expect(floorChip).not.toContain('3080');
  expect(floorChip).not.toContain('MSL');
  expect(ceilingChip).toContain('data-hold="LTA 3 ALPES, GND–FL 195"');
  expect(ceilingChip).not.toContain('6740');
  expect(ceilingChip).not.toContain('MSL');

  const tallPaper = { w: 400, h: 400, x: (metres: number) => metres / 25, y: (z: number) => 400 - z / 20 };
  const [flCut] = airspaceAlong(line, [flZone], tallPaper).names;
  expect(flCut!.art).toContain('>D FL 125<');
  expect(flCut!.art).not.toContain('3080');
  const [gndCut] = airspaceAlong(line, [groundToFl], tallPaper).names;
  expect(gndCut!.art).toContain('>TMZ to FL 195<');
  expect(gndCut!.art).not.toContain('6740');

  /* conservative check limits stay unchanged */
  expect(limitsOver(flZone, 500)).toEqual([3080, 6740]);
  expect(meetsGround(flZone, 3000)).toBe(true);
  expect(meetsGround(flZone, 2800)).toBe(false);
});

it('keeps feet MSL and AGL zone labels unchanged', () => {
  const mslZone = bounded({ metres: 2895.6, overGround: false }, { metres: 5943.6, overGround: false }, 'D', 'Kobarid');
  const aglZone = bounded({ metres: 304.8, overGround: true }, { metres: 914.4, overGround: true }, 'D', 'Agl');
  const gndToAgl = bounded({ metres: 0, overGround: true }, { metres: 304.8, overGround: true }, 'D', 'GndAgl');
  const mslRoom = limitsOver(mslZone, 500);
  const aglRoom = limitsOver(aglZone, 500);

  expect(limitText(format(), mslZone.floor, mslRoom[0])).toBe('2900');
  expect(wordsOf(mslZone)).toBe('D 2900');
  expect(wordsOf(aglZone)).toBe('D 300 AGL');
  expect(wordsOf(gndToAgl)).toBe('D to 300 AGL');
  expect(zoneWords(format(), mslZone, mslRoom, false)).toBe('D 2900');
  expect(zoneWords(format(), mslZone, mslRoom, false, true)).toBe('D 2900 MSL');
  expect(zoneWords(format(), mslZone, mslRoom, true)).toBe('D to 5940');
  expect(zoneWords(format(), mslZone, mslRoom, true, true)).toBe('D to 5940 MSL');
  expect(zoneWords(format(), aglZone, aglRoom, false)).toBe('D 800');
  expect(zoneWords(format(), aglZone, aglRoom, false, true)).toBe('D 800 MSL');

  expect(zoneChip(format(), mslZone, mslRoom, false, '')).toContain('data-hold="Kobarid, from 2900 m MSL"');
  expect(zoneChip(format(), mslZone, mslRoom, true, '')).toContain('data-hold="Kobarid, GND–5940 m MSL"');
});
