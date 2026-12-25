// @vitest-environment happy-dom
import { afterAll, expect, it } from 'vitest';
import type { SampleOptions } from '@av/sample';
import { act } from '../src/core/run.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { faults } from './faults.ts';
import { openPhone, quietly, sampleFeed } from './phone.ts';

/* nothing may leave the page */
Object.defineProperties(navigator, {
  clipboard: { value: { writeText: async () => {} } },
  share: { value: async () => {} }
});
Object.assign(window, { open: () => null });
Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} });

quietly();
const broken: string[] = [];
const caught = (error: unknown): void => {
  broken.push(String((error as Error)?.stack ?? error).slice(0, 700));
};
process.on('unhandledRejection', caught);
afterAll(() => {
  process.off('unhandledRejection', caught);
});
const phone = await openPhone();

/** `TAPS=400 ROUNDS=12` for a long hunt, `SEED=7` for another path. */
const { TAPS = '60', ROUNDS = '4', SEED = '0' } = process.env;
const TAP_COUNT = Number(TAPS);
const LOOK_EVERY = 5;
interface Setting {
  readonly w: number;
  readonly h: number;
  readonly feed: Omit<SampleOptions, 'assets'>;
}
const SETTINGS: readonly Setting[] = [
  { w: 390, h: 844, feed: {} },
  { w: 320, h: 480, feed: { gaps: true } },
  { w: 1280, h: 800, feed: {} },
  { w: 844, h: 390, feed: { net: 'off' } },
  { w: 390, h: 700, feed: { gaps: true, net: 'late' } },
  { w: 1920, h: 1000, feed: { gaps: true } }
];
/** Numbers from 0 to 1 that look random and are the same in every run. */
function dice(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state * 1_664_525 + 1_013_904_223) >>> 0;
    return state / 2 ** 32;
  };
}
/** Any button or mark on the page that is open, now and then the ground of the map, or a pane pulled down. */
function nextTap(roll: () => number): string {
  const page = phone.root.querySelector('.page') ?? phone.root;
  const buttons = [...page.querySelectorAll<HTMLElement>('[data-act],[data-mark]:not([data-mark=""])')];
  if (!buttons.length || roll() < 0.08) return 'lower';
  if (roll() < 0.08) return `tap:${195_650 + roll() * 900},${128_200 + roll() * 1400}`;
  const { dataset } = buttons[Math.floor(roll() * buttons.length)]!;
  return dataset['act'] ?? dataset['mark']!;
}

it.each(Array.from({ length: Number(ROUNDS) }, (_, i) => i + 1))(
  'survives taps anywhere, round %i',
  { timeout: 20_000 + TAP_COUNT * 500 },
  async round => {
    const { w, h, feed } = SETTINGS[(round - 1) % SETTINGS.length]!;
    const roll = dice((round + Number(SEED)) * 7919);
    const path: string[] = [];
    connect(sampleFeed(feed));
    Object.assign(frame, { w, h });
    await phone.walk([]);
    for (let i = 1; i <= TAP_COUNT; i++) {
      const tap = nextTap(roll);
      path.push(tap);
      try {
        act(tap);
      } catch (error) {
        caught(error);
      }
      if (roll() < 0.6) await phone.settle();
      if (i % LOOK_EVERY && !broken.length) continue;
      await phone.settle();
      const way = `${w}×${h} ${JSON.stringify(feed)} ${path.slice(-10).join(' > ')}`;
      expect(broken, way).toEqual([]);
      expect(faults(phone.root), way).toEqual([]);
      expect([S.t, S.map.x, S.map.y, S.map.k].every(Number.isFinite), way).toBe(true);
    }
  }
);
