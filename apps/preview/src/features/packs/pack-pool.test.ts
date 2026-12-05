import { expect, it } from 'vitest';
import { pool } from './pack-pool';

/**
 * Runs `count` items through a pool of 6 to 16 lanes, from `start` when given, on a clock the items move: each takes `latency(time, running)` ms.
 * Returns the time taken and the lanes running at each second.
 */
async function run(latency: (time: number, running: number) => number, count = 6_000, start?: number): Promise<{ time: number; lanes: number[] }> {
  let time = 0, running = 0, finished = false;
  const due: Array<{ at: number; done: () => void }> = [], lanes: number[] = [];
  const whole = pool(Array.from({ length: count }), { min: 6, max: 16, ...(start ? { start } : {}), now: () => time }, new AbortController().signal, () => new Promise<void>(resolve => {
    running++;
    due.push({ at: time + latency(time, running), done: () => { running--; resolve(); } });
  })).then(() => { finished = true; });
  while (!finished) {
    for (let turn = 0; turn < 20; turn++) await Promise.resolve();
    const next = due.sort((a, b) => a.at - b.at).shift();
    if (!next) continue;
    if (Math.floor(next.at / 1_000) > Math.floor(time / 1_000)) lanes.push(running);
    time = next.at;
    next.done();
  }
  await whole;
  return { time, lanes };
}
const share = (lanes: number[], test: (open: number) => boolean) => lanes.filter(test).length / lanes.length;

it('opens every lane while each step raises throughput, and stays there', async () => {
  const { time, lanes } = await run(() => 60);
  expect(Math.max(...lanes)).toBe(16);
  // 6,000 items at 16 lanes take 22.5 s.
  expect(time).toBeLessThan(26_000);
  expect(share(lanes.slice(5), open => open === 16)).toBeGreaterThan(0.9);
});

it('stays near its limit on a connection whose speed wanders', async () => {
  let seed = 1, second = -1, factor = 1;
  const { time } = await run(now => {
    if (Math.floor(now / 1_000) !== second) { second = Math.floor(now / 1_000); seed = seed * 16_807 % 2_147_483_647; factor = 0.85 + 0.3 * seed / 2_147_483_647; }
    return 60 * factor;
  }, 12_000);
  // 45 s at 16 lanes, 120 s at 6.
  expect(time).toBeLessThan(60_000);
});

it('takes back a step that did not pay, and holds', async () => {
  // A link that carries 100 items a second however many lanes share it.
  const { lanes } = await run((_, running) => running * 10);
  expect(Math.max(...lanes)).toBeLessThanOrEqual(8);
  expect(share(lanes, open => open <= 6)).toBeGreaterThan(0.7);
});

it('narrows from its limit when throughput falls, and tries again later', async () => {
  // From 20 s to 40 s each lane past eight slows them all.
  const { lanes } = await run((now, running) => now > 20_000 && now < 40_000 ? 60 * Math.max(1, running / 8) ** 2 : 60, 16_000);
  expect(lanes[19]).toBe(16);
  expect(share(lanes.slice(22, 40), open => open < 16)).toBeGreaterThan(0.7);
  expect(Math.max(...lanes.slice(50))).toBe(16);
});

it('keeps a fixed count, stops every lane on the first failure and throws it', async () => {
  let open = 0, most = 0;
  await pool(Array.from({ length: 100 }), 4, new AbortController().signal, async () => { most = Math.max(most, ++open); await Promise.resolve(); open--; });
  expect(most).toBe(4);
  let started = 0;
  await expect(pool(Array.from({ length: 100 }), 4, new AbortController().signal, async () => { if (++started === 10) throw new Error('lost'); await Promise.resolve(); })).rejects.toThrow('lost');
  expect(started).toBeLessThan(15);
});

it('starts where it is told, and still narrows to its floor when throughput keeps falling', async () => {
  // Fast for 5 s, then a link that slows by the second for half a minute.
  const { lanes } = await run(now => now < 5_000 ? 60 : 60 * 1.15 ** Math.min(30, (now - 5_000) / 1_000), 6_000, 12);
  expect(lanes[0]).toBe(12);
  expect(Math.max(...lanes.slice(0, 5))).toBe(16);
  expect(Math.min(...lanes)).toBe(6);
});
