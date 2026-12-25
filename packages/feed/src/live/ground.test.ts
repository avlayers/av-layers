import { describe, expect, it, vi } from 'vitest';
import { squareAround, WORLD, xy, type Box } from '@av/pilot';
import { blank, ready, valueOf } from '../reading.ts';
import { createGround, heightsOf, TILE, tilesFor } from './ground.ts';
import { RequestCache } from './requests.ts';

const at = xy(47, 11);
const around = (reach: number): Box => squareAround(at, reach);
/** A plane that rises one metre a unit to the east. */
const plane = (z: number, x: number): Int16Array =>
  Int16Array.from(
    { length: TILE * TILE },
    (_, n) => Math.round(((x + ((n % TILE) + 0.5) / TILE) * WORLD) / 2 ** z - at[0]) + 1000
  );

describe('ground from height tiles', () => {
  it('takes the coarsest tiles that are fine enough, and never too many', () => {
    expect([tilesFor(around(14), 60).zoom, tilesFor(around(14), 75).zoom, tilesFor(around(450), 110).zoom]).toEqual([
      10, 10, 9
    ]);
    /* never coarser than asked for, unless it would take too many */
    for (const cell of [30, 60, 75, 110, 300]) {
      const { zoom } = tilesFor(around(14), cell);
      const metres = (40_075_016 * Math.cos((47 * Math.PI) / 180)) / 2 ** zoom / TILE;
      expect(metres).toBeLessThanOrEqual(cell);
    }
    const far = tilesFor(around(20_000), 100);
    expect((far.x1 - far.x0 + 1) * (far.y1 - far.y0 + 1)).toBeLessThanOrEqual(20);
  });
  it('reads heights between pixels and across the seams of tiles', async () => {
    const fetchTile = vi.fn(async (url: string | URL | Request) => new Response(String(url)));
    const requests = new RequestCache();
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      fetchTile as typeof fetch
    );
    expect(ground(around(800), 150).state).toBe('loading');
    const relief = await vi.waitFor(() => {
      const value = valueOf(ground(around(800), 150));
      expect(value).not.toBeNull();
      return value!;
    });
    for (let x = at[0] - 790; x < at[0] + 790; x += 37)
      expect(relief.at(x, at[1]), String(x)).toBeCloseTo(1000 + x - at[0], -0.5);
    expect(relief.at(at[0] - 5000, at[1])).toBeNull();
    const asked = fetchTile.mock.calls.length;
    expect(valueOf(ground(around(790), 150))).toBe(relief);
    expect(fetchTile.mock.calls.length).toBe(asked);
  });
  /** Ground of which only some tiles are there, by the status of each zoom. */
  const some = (statusOf: (z: number) => number) =>
    createGround(
      new RequestCache(),
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      async url => {
        const status = statusOf(Number(String(url).split('/')[0]));
        return new Response(status === 200 ? String(url) : null, { status });
      }
    );
  it('is the sea where nobody has any tile, and unknown where one is broken', async () => {
    const sea = some(() => 404);
    await vi.waitFor(() => expect(valueOf(sea(around(20), 100))?.at(...at)).toBe(0));
    const broken = createGround(
      new RequestCache(),
      () => 'x',
      async () => null,
      async () => new Response('x')
    );
    await vi.waitFor(() => expect(broken(around(20), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
  });
  it('is read from a coarser tile where nobody has the fine one, and is as smooth as that', async () => {
    const ground = some(z => (z > 7 ? 404 : 200));
    const relief = await vi.waitFor(() => {
      const value = valueOf(ground(around(150), 100));
      expect(value).not.toBeNull();
      return value!;
    });
    for (let x = at[0] - 140; x < at[0] + 140; x += 13)
      expect(Math.abs(relief.at(x, at[1])! - (1000 + x - at[0])), String(x)).toBeLessThan(3);
    expect(valueOf(ground(around(150), 100))).toBe(relief);
    /* a coarser tile that did not come says nothing about the sea */
    const cut = some(z => (z > 7 ? 404 : 503));
    await vi.waitFor(() => expect(cut(around(150), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
  });
  it('has a hole where one tile did not come, and is another relief once it is there', async () => {
    let isDown = true;
    const requests = new RequestCache();
    const ground = createGround(
      requests,
      (z, x, y) => `${z}/${x}/${y}`,
      async blob => {
        const [z, x] = (await blob.text()).split('/').map(Number);
        return plane(z!, x!);
      },
      async url => {
        const east = tilesFor(around(800), 150).x1;
        return isDown && String(url).split('/')[1] === String(east)
          ? new Response('', { status: 503 })
          : new Response(String(url));
      }
    );
    const ask = () => ground(around(800), 150);
    ask();
    await vi.waitFor(() => {
      expect(ask()).toMatchObject({ state: 'ready', rest: blank('failed') });
    });
    const holed = valueOf(ask())!;
    expect([holed.at(at[0] - 790, at[1]) === null, holed.at(at[0] + 790, at[1])]).toEqual([false, null]);
    isDown = false;
    requests.retry();
    await vi.waitFor(() => {
      expect(ask()).toEqual(ready(valueOf(ask())));
      expect(valueOf(ask())?.at(at[0] + 790, at[1])).toBeCloseTo(1790, -0.5);
    });
    expect(valueOf(ask())).not.toBe(holed);
  });
  it('decodes red and green, and flattens the deep sea', () => {
    expect([...heightsOf([128, 0, 0, 255, 134, 244, 99, 255, 100, 0, 0, 255])]).toEqual([0, 1780, 0]);
  });
});
