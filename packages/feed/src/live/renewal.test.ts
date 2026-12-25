import { expect, it, vi } from 'vitest';
import { createRenewal } from './renewal.ts';

const MINUTE = 60_000;
/** Checks once a minute, for this many minutes. */
function start(renew: () => Promise<void>) {
  let now = 0;
  const report = vi.fn();
  const { renewNow, renewIfDue } = createRenewal({ now: () => now, renew, report });
  return {
    renewNow,
    report,
    async pass(minutes: number): Promise<void> {
      for (let i = 0; i < minutes; i++) {
        now += MINUTE;
        renewIfDue();
        await Promise.resolve();
        await Promise.resolve();
      }
    },
    set(ms: number): void {
      now = ms;
    }
  };
}

it('runs every five minutes, and one minute after a failure', async () => {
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
it('runs at once after the clock of the device was set back', async () => {
  const renew = vi.fn(async () => {});
  const { pass, set } = start(renew);
  set(100 * MINUTE);
  await pass(1);
  set(10 * MINUTE);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(2);
});
it('runs at once on request, but only once at a time', async () => {
  let done!: () => void;
  const renew = vi.fn(
    () =>
      new Promise<void>(end => {
        done = end;
      })
  );
  const { renewNow, pass } = start(renew);
  renewNow();
  renewNow();
  await pass(20);
  expect(renew).toHaveBeenCalledTimes(1);
  done();
  await pass(4);
  renewNow();
  expect(renew).toHaveBeenCalledTimes(2);
});
