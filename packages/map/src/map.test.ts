import { describe, expect, it } from 'vitest';
import { gridRelief, metresPerUnit, WORLD, xy, type Pos } from '@av/pilot';
import {
  clampView,
  edges,
  fitView,
  scaleOf,
  toScreen,
  toWorld,
  viewBounds,
  WHOLE_WORLD,
  zoomAt,
  zoomOf,
  type Range,
  type Size,
  type View
} from './camera.ts';
import { paintGrid, sampleGrid } from './colours.ts';
import { placeLabel, placeMarks, type MarkWish } from './marks.ts';
import { Room } from './room.ts';
import { peaks, spread, type Value } from './values.ts';

const phone: Size = { w: 390, h: 760, below: 180 };
const alps: Range = { box: [195_000, 130_000, 197_000, 132_000], least: 0.05, most: 30 };

describe.each<[string, Size]>([
  ['over its lower part', phone],
  ['beside it', { w: 844, h: 390, below: 87, beside: 405 }]
])('where the map looks with a pane %s', (_where, size) => {
  const [right, floor] = edges(size);
  const a = right * 0.2;
  const b = floor * 0.35;
  it('goes from the ground to the screen and back', () => {
    const view: View = { x: 196_000, y: 131_000, k: 1.7 };
    const [px, py] = toScreen(view, size, 196_050, 130_900);
    const [x, y] = toWorld(view, size, px, py);
    expect([x, y]).toEqual([expect.closeTo(196_050, 6), expect.closeTo(130_900, 6)]);
    expect(toScreen(view, size, view.x, view.y)).toEqual([right / 2, floor / 2]);
    expect(zoomOf(scaleOf(9.4))).toBeCloseTo(9.4, 9);
  });
  it('keeps the ground under the fingers while it zooms', () => {
    const view: View = { x: 196_000, y: 131_000, k: 2 };
    const before = toWorld(view, size, a, b);
    zoomAt(view, size, alps, a, b, 1.4);
    expect(toWorld(view, size, a, b)).toEqual([expect.closeTo(before[0], 6), expect.closeTo(before[1], 6)]);
  });
  it('never leaves its range', () => {
    const view: View = { x: 0, y: 0, k: 0.0001 };
    clampView(view, size, alps);
    const [x0, y0, x1, y1] = viewBounds(view, size);
    expect(x0 >= 195_000 - 1e-6 && x1 <= 197_000 + 1e-6 && y0 >= 130_000 - 1e-6 && y1 <= 132_000 + 1e-6).toBe(true);
    clampView(view, { w: 3000, h: 400, below: 0 }, WHOLE_WORLD);
    expect(view.k * WORLD).toBeGreaterThanOrEqual(3000);
  });
  it('brings the upper edge of a land that ends out from under the buttons', () => {
    const view: View = { x: 196_000, y: 0, k: 1.7 };
    clampView(view, size, { ...alps, over: 110 });
    expect(toScreen(view, size, 196_000, 130_000)[1]).toBeCloseTo(110, 6);
  });
  it('shows every point clear of the edges', () => {
    const points: Pos[] = [
      [195_700, 130_800],
      [196_100, 131_300],
      [195_900, 130_700]
    ];
    const view = fitView(points, size, alps);
    for (const p of points) {
      const [px, py] = toScreen(view, size, ...p);
      expect(px > 30 && px < right - 30 && py > 20 && py < floor - 14, `${px} ${py}`).toBe(true);
    }
    expect(fitView([[196_000, 131_000]], size, alps).k).toBe(7);
  });
});

describe('the marks of launches', () => {
  const wish = (id: string, x: number, y: number, more: Partial<MarkWish> = {}): MarkWish => ({
    id,
    x,
    y,
    name: 'Name',
    open: false,
    named: true,
    ...more
  });
  const place = (wishes: MarkWish[], far = false, room = new Room()) =>
    placeMarks(wishes, phone, room, { far, measure: text => text.length * 7 });
  it('make room for the first, and shrink what is in its way', () => {
    expect(
      place([wish('a', 100, 100), wish('b', 115, 104), wish('c', 101, 101)]).map(({ id, form }) => `${id} ${form}`)
    ).toEqual(['a full']);
    expect(place([wish('a', 100, 100), wish('b', 100, 134)]).map(({ form }) => form)).toEqual(['full', 'dot']);
  });
  it('always show the open one', () => {
    expect(place([wish('a', 100, 100), wish('b', 101, 100, { open: true })]).at(-1)).toMatchObject({
      id: 'b',
      form: 'full'
    });
  });
  it('cut a name that fits on neither side', () => {
    const name = 'x'.repeat(40);
    expect(place([wish('a', 250, 100, { name, open: true })])[0]).toMatchObject({ side: 'left', most: 216 });
    expect(place([wish('a', 250, 100, { name })])[0]).toEqual({ id: 'a', x: 250, y: 100, form: 'full', side: null });
  });
  it('put the name where there is room', () => {
    expect(place([wish('a', 370, 100)])[0]!.side).toBe('left');
    expect(
      place(
        [wish('a', 100, 100)],
        false,
        new Room([
          [110, 80, 390, 120],
          [0, 80, 80, 120]
        ])
      )[0]!.side
    ).toBeNull();
  });
  it('are dots from far away and stay off the pane', () => {
    expect(place([wish('a', 100, 100)], true)[0]!.form).toBe('dot');
    expect(place([wish('a', 100, 572, { value: '2.4' })])[0]!.form).toBe('dot');
  });
  it('carry the number of the layer', () => {
    expect(
      place([wish('a', 100, 100, { value: '2.4' }), wish('b', 100, 126, { value: '1.0' })]).map(({ form }) => form)
    ).toEqual(['value', 'dot']);
  });
  it('has its name under the number', () => {
    expect(
      place([
        wish('a', 100, 100, { value: '2.4' }),
        wish('b', 8, 300, { value: '2.4', open: true, name: 'A long name' })
      ]).map(({ side }) => side)
    ).toEqual(['below', null]);
  });
  const label = { x: 100, y: 100, wide: 40 };
  it('never lay one label on another', () => {
    const room = new Room();
    const side = () => placeLabel(label, phone, room);
    expect([side(), side(), side()]).toEqual(['right', 'left', null]);
  });
  it('leave no label under a button', () => {
    expect(placeLabel(label, phone, new Room([[110, 90, 200, 110]]))).toBe('left');
    expect(placeLabel({ ...label, wide: 400 }, phone, new Room())).toBeNull();
  });
});

describe('numbers of a layer', () => {
  it('stand still while the map moves', () => {
    const seen = (dx: number) => {
      const out = new Set<string>();
      spread([dx, 0, dx + 400, 400], 1, 60, (x, y) => out.add(`${x},${y}`));
      return out;
    };
    const a = seen(0);
    const b = seen(23);
    expect([...a].filter(one => b.has(one)).length / a.size).toBeGreaterThan(0.75);
  });
  it('name the highest and lowest places, apart from each other', () => {
    const samples: Value[] = [];
    for (let x = 0; x < 100; x += 4)
      for (let y = 0; y < 100; y += 4)
        samples.push({ x, y, v: Math.max(9 - Math.hypot(x - 20, y - 20), 8 - Math.hypot(x - 80, y - 80), 0) });
    expect(peaks(samples, true, 25, 3).map(({ x, y }) => [x, y])).toEqual([
      [20, 20],
      [80, 80]
    ]);
    expect(peaks(samples, true, 25, 1)).toHaveLength(1);
    expect(
      peaks(
        [
          { x: 0, y: 0, v: 1 },
          { x: 50, y: 0, v: 1 }
        ],
        true,
        10,
        3
      )
    ).toEqual([]);
  });
});

describe('a coloured picture', () => {
  const scale = { steps: [1, 2, 3], colors: ['#102030', '#405060', '#708090'] } as never;
  it('is empty below its first step and where nothing is known', () => {
    const grid = sampleGrid(x => (x > 200 ? null : x / 50), [0, 0, 300, 100], 1, 32);
    const { w, pixels } = paintGrid(grid, 8, { scale });
    const ink = (x: number) => {
      const at = Math.floor(((x - grid.x0) / grid.step) * 8) * 4 + w * 4 * 4;
      return [...pixels.slice(at, at + 4)];
    };
    expect([ink(20), ink(70), ink(120), ink(170), ink(290)]).toEqual([
      [0, 0, 0, 0],
      [16, 32, 48, 205],
      [64, 80, 96, 205],
      [112, 128, 144, 205],
      [0, 0, 0, 0]
    ]);
  });
  it('blends into the next hour', () => {
    const grid = sampleGrid(() => 1.5, [0, 0, 64, 64], 1, 32);
    const next = { v: grid.v.map(() => 3.5), share: 1 };
    expect([...paintGrid(grid, 4, { scale, next }).pixels.slice(0, 3)]).toEqual([112, 128, 144]);
  });
});

it('knows the ground it stands on in 3D', async () => {
  const { World } = await import('./relief/world.ts');
  const middle = xy(47, 11);
  const cell = 20;
  const relief = gridRelief({
    x0: middle[0] - 600,
    y0: middle[1] - 600,
    size: cell,
    cols: 60,
    rows: 60,
    z: Array.from({ length: 3600 }, (_, n) => 1000 + (n % 60) * 10)
  });
  const world = new World(middle, relief, relief);
  const at = world.at(middle[0] + 100, middle[1] - 40, 1500);
  const back = world.back(at);
  expect(at[0]).toBeCloseTo(0.1 * metresPerUnit(middle[1]), 6);
  expect(at[2]).toBeLessThan(0);
  expect(back).toEqual([
    expect.closeTo(middle[0] + 100, 4),
    expect.closeTo(middle[1] - 40, 4),
    expect.closeTo(1500, 4)
  ]);
  expect(world.inside(...middle)).toBe(true);
  expect(world.fine().corners.every(Number.isFinite)).toBe(true);
  expect(world.light(360, { height: 40, from: 135 }).some(v => v > 0)).toBe(true);
});
