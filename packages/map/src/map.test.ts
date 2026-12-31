import { describe, expect, it } from 'vitest';
import { gridRelief, metresPerUnit, routeLine, WORLD, xy, type Pos } from '@av/pilot';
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
import { paintGrid, placesOver, sampleGrid } from './colours.ts';
import { placeLabel, placeMarks, type MarkRequest } from './marks.ts';
import { writeNames, type Name } from './names.ts';
import { Room, type Rect } from './room.ts';
import { peaks, spread, type Value } from './values.ts';

const phone: Size = { w: 390, h: 760, below: 180 };
const alps: Range = { box: [195_000, 130_000, 197_000, 132_000], min: 0.05, max: 30 };

describe.each<[string, Size]>([
  ['over its lower part', phone],
  ['beside it', { w: 844, h: 390, below: 87, beside: 405 }]
])('where the map looks with a pane %s', (_where, size) => {
  const [right, floor] = edges(size);
  const a = right * 0.2;
  const b = floor * 0.35;
  it('converts from the map to the screen and back', () => {
    const view: View = { x: 196_000, y: 131_000, k: 1.7 };
    const [px, py] = toScreen(view, size, 196_050, 130_900);
    const [x, y] = toWorld(view, size, px, py);
    expect([x, y]).toEqual([expect.closeTo(196_050, 6), expect.closeTo(130_900, 6)]);
    expect(toScreen(view, size, view.x, view.y)).toEqual([right / 2, floor / 2]);
    expect(zoomOf(scaleOf(9.4))).toBeCloseTo(9.4, 9);
  });
  it('keeps the place under the fingers during a zoom', () => {
    const view: View = { x: 196_000, y: 131_000, k: 2 };
    const before = toWorld(view, size, a, b);
    zoomAt(view, size, alps, a, b, 1.4);
    expect(toWorld(view, size, a, b)).toEqual([expect.closeTo(before[0], 6), expect.closeTo(before[1], 6)]);
  });
  it('stays within its range', () => {
    const view: View = { x: 0, y: 0, k: 0.0001 };
    clampView(view, size, alps);
    const [x0, y0, x1, y1] = viewBounds(view, size);
    expect(x0 >= 195_000 - 1e-6 && x1 <= 197_000 + 1e-6 && y0 >= 130_000 - 1e-6 && y1 <= 132_000 + 1e-6).toBe(true);
    clampView(view, { w: 3000, h: 400, below: 0 }, WHOLE_WORLD);
    expect(view.k * WORLD).toBeGreaterThanOrEqual(3000);
  });
  it('has no negative size below a pane that is higher than the map', () => {
    expect(edges({ w: 390, h: 200, below: 320, beside: 400 })).toEqual([0, 0]);
    const [x0, y0, x1, y1] = viewBounds({ x: 196_000, y: 131_000, k: 2 }, { w: 390, h: 200, below: 320 });
    expect([x1 > x0, y1 >= y0]).toEqual([true, true]);
  });
  it('leaves space above the upper edge of the land, for the buttons', () => {
    const view: View = { x: 196_000, y: 0, k: 1.7 };
    clampView(view, size, { ...alps, over: 110 });
    expect(toScreen(view, size, 196_000, 130_000)[1]).toBeCloseTo(110, 6);
  });
  it('shows all points with a margin', () => {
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
  it('fits a short route crossing the date line without a world-spanning box', () => {
    for (const points of [
      routeLine([
        { lat: 65.9, lon: 179.9 },
        { lat: 65.9, lon: -179.9 }
      ]),
      routeLine([
        { lat: 65.9, lon: -179.9 },
        { lat: 65.9, lon: 179.9 }
      ])
    ]) {
      const view = fitView(points, size, WHOLE_WORLD);
      expect(view.k).toBeGreaterThan(1);
      for (const p of points) {
        const [px, py] = toScreen(view, size, ...p);
        expect(px > 20 && px < right - 20 && py > 20 && py < floor - 14, `${px} ${py}`).toBe(true);
      }
    }
  });
  it('shows them beside what lies over a small map', () => {
    const over = { top: 62, right: 26, bottom: 78, left: 58 };
    const small: Size = { w: 844, h: 300, below: 0, beside: 390 };
    const points: Pos[] = [
      [195_900, 130_950],
      [195_920, 131_050]
    ];
    const view = fitView(points, small, alps, { over });
    const rows = points.map(at => toScreen(view, small, ...at)[1]);
    expect([Math.min(...rows) > over.top + 15, Math.max(...rows) < small.h - over.bottom - 15]).toEqual([true, true]);
  });
});

describe('a map behind two columns', () => {
  const [left, right] = [330, 1280 - 390];
  const size: Size = { w: 1280, h: 712, below: 0, behind: { left, right: 390 } };
  it('shows all points between them', () => {
    const points: Pos[] = [
      [195_700, 130_800],
      [196_100, 131_300]
    ];
    const view = fitView(points, size, alps);
    const [from, to] = points.map(at => toScreen(view, size, ...at)[0]) as [number, number];
    expect([from > left + 30, to < right - 30]).toEqual([true, true]);
    expect(from + to).toBeCloseTo(left + right, 6);
  });
  it.each([
    [0, 195_000, left],
    [400_000, 197_000, right]
  ])('can have its edge beside a column', (x, edge, at) => {
    const view: View = { x, y: 131_000, k: 2 };
    clampView(view, size, alps);
    expect(toScreen(view, size, edge, 131_000)[0]).toBeCloseTo(at, 6);
  });
});

describe('marks of launches', () => {
  const wish = (id: string, x: number, y: number, more: Partial<MarkRequest> = {}): MarkRequest => ({
    id,
    x,
    y,
    name: 'Name',
    chosen: false,
    named: true,
    ...more
  });
  const place = (wishes: MarkRequest[], far = false, room = new Room(), max?: number) =>
    placeMarks(wishes, phone, room, {
      isFar: far,
      ...(max !== undefined && { max }),
      measure: text => text.length * 7
    });
  it('are placed in order of priority, and get smaller where there is no space', () => {
    expect(
      place([wish('a', 100, 100), wish('b', 115, 104), wish('c', 101, 101)]).map(({ id, form }) => `${id} ${form}`)
    ).toEqual(['a full', 'b small', 'c small']);
    expect(place([wish('a', 100, 100), wish('b', 100, 134)]).map(({ form }) => form)).toEqual(['full', 'dot']);
  });
  it('become small once the button limit is reached', () => {
    expect(
      place(
        [wish('a', 100, 100), wish('b', 101, 100), wish('c', 200, 100), wish('d', 300, 100)],
        false,
        new Room(),
        2
      ).map(({ id, form }) => `${id} ${form}`)
    ).toEqual(['a full', 'b small', 'c full', 'd small']);
  });
  it('give the chosen launch its room before the others, with its name', () => {
    const [first, ...others] = place([wish('a', 100, 100), wish('b', 101, 100, { chosen: true, blank: true })]);
    expect([first, others]).toEqual([
      { id: 'b', x: 101, y: 100, form: 'full', label: { side: 'right', from: 28 } },
      [{ id: 'a', x: 100, y: 100, form: 'small', label: null }]
    ]);
    expect(place([wish('a', 100, 100, { chosen: true, named: false })], true)[0]).toMatchObject({
      form: 'full',
      label: null
    });
  });
  it('have two lines beside the chosen launch, if there is room for both', () => {
    const below: Rect = [110, 112, 200, 130];
    const sideWith = (note?: string) =>
      place([wish('a', 100, 100, { chosen: true, ...(note && { note }) })], false, new Room([[below], []]))[0]!.label!
        .side;
    expect([sideWith(), sideWith('2010 m')]).toEqual(['right', 'left']);
  });
  it('shorten a name that fits on neither side', () => {
    const name = 'x'.repeat(40);
    expect(place([wish('a', 250, 100, { name, chosen: true })])[0]).toMatchObject({
      label: { side: 'left', from: 28, max: 216 }
    });
    expect(place([wish('a', 250, 100, { name })])[0]).toEqual({
      id: 'a',
      x: 250,
      y: 100,
      form: 'full',
      label: null
    });
  });
  it('have the name on the side with space', () => {
    expect(place([wish('a', 370, 100)])[0]!.label).toEqual({ side: 'left', from: 20 });
    expect(
      place(
        [wish('a', 100, 100)],
        false,
        new Room([
          [
            [110, 80, 390, 120],
            [0, 80, 80, 120]
          ],
          []
        ])
      )[0]!.label
    ).toBeNull();
  });
  it('are dots at small scales and are not below the pane', () => {
    expect(place([wish('a', 100, 100)], true)[0]!.form).toBe('dot');
    expect(place([wish('a', 100, 572, { value: '2.4' })])[0]!.form).toBe('dot');
  });
  it('have the value of the layer', () => {
    expect(
      place([wish('a', 100, 100, { value: '2.4' }), wish('b', 100, 126, { value: '1.0' })]).map(({ form }) => form)
    ).toEqual(['value', 'dot']);
  });
  it('have the name below the value', () => {
    const values = [wish('a', 100, 100, { value: '2.4' }), wish('b', 30, 300, { value: '2.4', name: 'A long name' })];
    expect(place(values).map(({ label }) => label)).toEqual([{ side: 'below', from: 14 }, null]);
  });
  const label = { x: 100, y: 100, wide: 40 };
  it('have labels that do not overlap', () => {
    const room = new Room();
    const side = () => placeLabel(label, phone, room)?.side;
    expect([side(), side(), side()]).toEqual(['right', 'left', undefined]);
  });
  it('have no label below a button or another text', () => {
    const area: Rect = [110, 90, 200, 110];
    expect(placeLabel(label, phone, new Room([[area], []]))?.side).toBe('left');
    expect(placeLabel(label, phone, new Room([[], [area]]))?.side).toBe('left');
    expect(place([wish('a', 110, 100)], false, new Room([[], [area]]))).toHaveLength(1);
    expect(placeLabel({ ...label, wide: 400 }, phone, new Room())).toBeNull();
  });
});

describe('map names across the date line', () => {
  it('draws town names on both sides of ±180° at view.x = WORLD, 0, and WORLD + 500', () => {
    const lat = 65.9;
    const names: readonly Name[] = [
      { text: 'WestTown', at: xy(lat, 179.9), rank: 1 },
      { text: 'EastTown', at: xy(lat, -179.9), rank: 1 }
    ];
    const y = names[0]!.at[1];
    const size: Size = { w: 1280, h: 720, below: 0 };
    const style = {
      city: { font: '12px sans', color: '#000', halo: '#fff', haloWidth: 2 },
      town: { font: '12px sans', color: '#000', halo: '#fff', haloWidth: 2 },
      village: { font: '12px sans', color: '#000', halo: '#fff', haloWidth: 2 },
      summit: { font: '12px sans', color: '#000', halo: '#fff', haloWidth: 2 }
    };
    const drawAt = (vx: number) => {
      const drawn: { text: string; x: number }[] = [];
      const c = {
        textAlign: 'left',
        font: '',
        lineWidth: 0,
        strokeStyle: '',
        fillStyle: '',
        lineJoin: '',
        measureText: (t: string) => ({ width: t.length * 7 }),
        strokeText: () => {},
        fillText: (text: string, x: number) => drawn.push({ text, x })
      } as unknown as CanvasRenderingContext2D;
      writeNames(c, names, { view: { x: vx, y, k: 1 }, size }, new Room(), {
        style,
        wordy: true,
        height: m => `${m} m`
      });
      return drawn;
    };
    for (const vx of [WORLD, 0, WORLD + 500]) {
      const drawn = drawAt(vx);
      expect(drawn.map(({ text }) => text).sort(), `view.x=${vx}`).toEqual(['EastTown', 'WestTown']);
      for (const { x } of drawn) expect(x > 0 && x < size.w, `view.x=${vx}`).toBe(true);
    }
  });
});

describe('values of a layer', () => {
  it('stay in place while the map moves', () => {
    const seen = (dx: number) => {
      const out = new Set<string>();
      spread([dx, 0, dx + 400, 400], 1, 60, (x, y) => out.add(`${x},${y}`));
      return out;
    };
    const a = seen(0);
    const b = seen(23);
    expect([...a].filter(one => b.has(one)).length / a.size).toBeGreaterThan(0.75);
  });
  it('include the highest and lowest places, at a distance from each other', () => {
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
  it('is transparent below the first step and nearer to a place without data', () => {
    const grid = sampleGrid(x => (x > 200 ? null : x / 50), placesOver([0, 0, 300, 100], 32));
    const { w, pixels } = paintGrid(grid, 8, { scale });
    const ink = (x: number) => {
      const at = Math.floor(((x - grid.x0) / grid.step) * 8) * 4 + w * 4 * 4;
      return [...pixels.slice(at, at + 4)];
    };
    /* the last value is at 192 */
    expect([ink(20), ink(70), ink(120), ink(170), ink(204), ink(212), ink(290)]).toEqual([
      [0, 0, 0, 0],
      [16, 32, 48, 204],
      [64, 80, 96, 204],
      [112, 128, 144, 204],
      [112, 128, 144, 204],
      [0, 0, 0, 0],
      [0, 0, 0, 0]
    ]);
  });
  it('blends with the next hour', () => {
    const grid = sampleGrid(() => 1.5, placesOver([0, 0, 64, 64], 32));
    const next = { v: grid.v.map(() => 3.5), share: 1 };
    expect([...paintGrid(grid, 4, { scale, next }).pixels.slice(0, 3)]).toEqual([112, 128, 144]);
  });
  it('is that of the nearest hour where the other one has no data', () => {
    const [some, none] = [1.5, null].map(value => sampleGrid(() => value, placesOver([0, 0, 64, 64], 32)));
    const isPainted = (now: typeof some, next: typeof some, share: number): boolean =>
      paintGrid(now!, 4, { scale, next: { v: next!.v, share } }).pixels[3]! > 0;
    expect([0.4, 0.6].map(share => isPainted(some, none, share))).toEqual([true, false]);
    expect([0.4, 0.6].map(share => isPainted(none, some, share))).toEqual([false, true]);
  });
});

it('returns heights of the terrain for the 3D view', async () => {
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
  const at = world.toPoint(middle[0] + 100, middle[1] - 40, 1500);
  const back = world.fromPoint(at);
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
