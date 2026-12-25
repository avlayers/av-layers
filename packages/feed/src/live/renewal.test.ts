import { expect, it, vi } from 'vitest';
import { createRenewal } from './renewal.ts';

const MINUTE = 60_000;
/** Looks once a minute, for as many minutes as told. */
function start(renew: () => Promise<void>) {
  let now = 0;
  const report = vi.fn();
  const look = createRenewal({ now: () => now, renew, report });
  return {
    report,
    async pass(minutes: number): Promise<void> {
      for (let i = 0; i < minutes; i++) {
        now += MINUTE;
        look();
        await Promise.resolve();
        await Promise.resolve();
      }
    },
    set(ms: number): void {
      now = ms;
    }
  };
}

it('looks every five minutes, and after a minute when nobody answered', async () => {
  const renew = vi.fn(async () => {});
  const { report, pass } = start(renew);
  await pass(4);
  expect(renew).not.toHaveBeenCalled();
  await pass(1);
  expect(report.mock.calls).toEqual([[undefined]]);
  const lost = new TypeError('Failed to fetch');
  renew.mockRejectedValueOnce(lost);
  await pass(5);
  expect(report).toHaveBeenLastCalledWith(lost);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(3);
});
it('looks at once when the clock of the phone was put back', async () => {
  const renew = vi.fn(async () => {});
  const { pass, set } = start(renew);
  set(100 * MINUTE);
  await pass(1);
  set(10 * MINUTE);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(2);
});
it('never looks twice at a time', async () => {
  const renew = vi.fn(() => new Promise<void>(() => {}));
  await start(renew).pass(20);
  expect(renew).toHaveBeenCalledTimes(1);
});
