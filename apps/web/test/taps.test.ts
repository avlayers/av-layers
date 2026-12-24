// @vitest-environment happy-dom
import { createSampleFeed, type SampleOptions } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { afterAll, expect, it, vi } from 'vitest';
import { act } from '../src/core/run.ts';
import { reset } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { frame } from '../src/shell/size.ts';
import { faults, KEPT, openPhone, S } from './phone.ts';

/* nothing may leave the page */
Object.defineProperties(navigator, {
  clipboard: { value: { writeText: async () => {} } },
  share: { value: async () => {} }
});
Object.assign(window, { open: () => null });
Object.assign(URL, { createObjectURL: () => 'blob:x', revokeObjectURL() {} });
const complaints = vi.spyOn(console, 'error');
const broken: string[] = [];
const caught = (error: unknown): void => {
  broken.push(String((error as Error)?.stack ?? error).slice(0, 700));
};
process.on('unhandledRejection', caught);
afterAll(() => {
  process.off('unhandledRejection', caught);
});

const phone = await openPhone();
/** Numbers that look random and are the same in every run. */
const dice = (seed: number) => () => {
  seed = (seed * 1_664_525 + 1_013_904_223) >>> 0;
  return seed / 2 ** 32;
};
/** `TAPS=400 ROUNDS=12` for a long hunt. */
const TAPS = Number(process.env['TAPS'] ?? 60);
const ROUNDS = Number(process.env['ROUNDS'] ?? 4);
const PLACES: readonly (readonly [w: number, h: number, feed: Omit<SampleOptions, 'assets'>])[] = [
  [390, 844, {}],
  [320, 480, { gaps: true }],
  [1280, 800, {}],
  [844, 390, { net: 'off' }],
  [390, 700, { gaps: true, net: 'late' }],
  [1920, 1000, { gaps: true }]
];

it.each(Array.from({ length: ROUNDS }, (_, i) => i + 1))(
  'survives taps anywhere, round %i',
  async round => {
    const [w, h, options] = PLACES[(round - 1) % PLACES.length]!;
    const roll = dice((round + Number(process.env['SEED'] ?? 0)) * 7919);
    const path: string[] = [];
    connect(createSampleFeed({ assets: sampleAssets(), ...options }));
    Object.assign(frame, { w, h });
    reset({ t: 13, routes: KEPT });
    await phone.settle();
    for (let i = 1; i <= TAPS; i++) {
      const buttons = [...phone.root.querySelectorAll<HTMLElement>('[data-act]')];
      const page = phone.root.querySelector('.page');
      const open = page ? buttons.filter(el => page.contains(el)) : buttons;
      const text = open.length ? open[Math.floor(roll() * open.length)]!.dataset['act']! : 'lower';
      const step =
        roll() < 0.08 ? 'lower' : roll() < 0.05 ? `here:${195_650 + roll() * 900},${128_200 + roll() * 1400}` : text;
      path.push(step);
      try {
        act(step);
      } catch (error) {
        caught(error);
      }
      if (roll() < 0.6) await phone.settle();
      if (i % 5 && !broken.length) continue;
      await phone.settle();
      const way = `${w}×${h} ${JSON.stringify(options)} ${path.slice(-10).join(' > ')}`;
      expect(broken, way).toEqual([]);
      expect(faults(phone.root), way).toEqual([]);
      expect([S.t, S.map.x, S.map.y, S.map.k].every(Number.isFinite), way).toBe(true);
    }
    expect(complaints).not.toHaveBeenCalled();
  },
  20_000 + TAPS * 500
);
