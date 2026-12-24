import { WORLD, xy } from '@av/pilot';
import { describe, expect, it, vi } from 'vitest';
import { valueOf } from '../reading.ts';
import type { Box } from '../feed.ts';
import { createAsks } from './asks.ts';
import { createGround, heightsOf, TILE, tilesFor } from './ground.ts';

const at = xy(47, 11);
const around = (reach: number): Box => [at[0] - reach, at[1] - reach, at[0] + reach, at[1] + reach];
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
    const asks = createAsks();
    const ground = createGround(
      asks,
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
  it('takes the open sea for sea level and a broken tile for unknown', async () => {
    const asks = createAsks();
    const answer = (status: number) =>
      createGround(
        asks,
        (z, x, y) => `${status}/${z}/${x}/${y}`,
        async () => new Int16Array(TILE * TILE),
        async () => new Response(null, { status })
      );
    const sea = answer(404);
    sea(around(20), 100);
    await vi.waitFor(() => expect(valueOf(sea(around(20), 100))?.at(...at)).toBe(0));
    const broken = createGround(
      createAsks(),
      () => 'x',
      async () => null,
      async () => new Response('x')
    );
    broken(around(20), 100);
    await vi.waitFor(() => expect(broken(around(20), 100)).toMatchObject({ state: 'blank', why: 'failed' }));
  });
  it('decodes red and green, and flattens the deep sea', () => {
    expect([...heightsOf([128, 0, 0, 255, 134, 244, 99, 255, 100, 0, 0, 255])]).toEqual([0, 1780, 0]);
  });
});
