import { expect, it } from 'vitest';
import { pool } from './pack-pool';

/** Runs 4,000 items that each take `cost(open)` ms with `open` running, on a clock the items move, and returns the most lanes open over each 50 items. */
async function lanesUsed(cost: (open: number) => number, lanes: Parameters<typeof pool>[1] = { min: 6, max: 16 }): Promise<number[]> {
  const used: number[] = [];
  let open = 0, time = 0;
  await pool(Array.from({ length: 4_000 }), typeof lanes === 'number' ? lanes : { ...lanes, now: () => time }, new AbortController().signal, async () => {
    used.push(++open);
    await Promise.resolve();
    // Items overlap, so each moves the clock by its share of the time.
    time += cost(open) / open; open--;
  });
  return Array.from({ length: used.length / 50 }, (_, block) => Math.max(...used.slice(block * 50, block * 50 + 50)));
}

it('opens more lanes while that raises throughput, up to its limit', async () => {
  const used = await lanesUsed(() => 60);
  expect(Math.max(...used)).toBe(16);
  expect(used.slice(-20).every(open => open >= 14)).toBe(true);
});

it('takes back a step that did not pay, and holds', async () => {
  // Each item takes longer by the square of those running: an added lane costs throughput.
  const used = await lanesUsed(open => open * open), late = used.slice(used.length / 2);
  expect(Math.max(...used)).toBeLessThanOrEqual(8);
  expect(late.filter(open => open <= 6).length).toBeGreaterThan(late.length * 0.7);
});

it('narrows from its limit when the connection gets worse', async () => {
  let items = 0;
  const used = await lanesUsed(() => ++items < 1_500 ? 60 : 600);
  expect(Math.max(...used)).toBe(16);
  expect(Math.min(...used.slice(-10))).toBeLessThan(16);
});

it('keeps a fixed count, stops every lane on the first failure and throws it', async () => {
  expect(Math.max(...await lanesUsed(() => 60, 4))).toBe(4);
  let started = 0;
  await expect(pool(Array.from({ length: 100 }), 4, new AbortController().signal, async () => { if (++started === 10) throw new Error('lost'); await Promise.resolve(); })).rejects.toThrow('lost');
  expect(started).toBeLessThan(15);
});
