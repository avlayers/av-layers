import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createRenewal } from './renewal.ts';

const MINUTE = 60_000;
beforeEach(() => {
  vi.useFakeTimers({ now: 0 });
});
afterEach(() => {
  vi.useRealTimers();
});
/** Checks once a minute, for this many minutes. */
function start(renew: () => Promise<boolean>) {
  const { renewNow, renewIfDue } = createRenewal({ now: Date.now, renew });
  return {
    renewNow,
    async pass(minutes: number): Promise<void> {
      for (let i = 0; i < minutes; i++) {
        await vi.advanceTimersByTimeAsync(MINUTE);
        renewIfDue();
        await vi.advanceTimersByTimeAsync(0);
      }
    }
  };
}
const done = async (): Promise<boolean> => true;

it('looks every five minutes, and every minute while something is missing', async () => {
  const renew = vi.fn(done);
  const { pass } = start(renew);
  await pass(4);
  expect(renew).not.toHaveBeenCalled();
  renew.mockResolvedValueOnce(false);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(1);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(2);
  await pass(4);
  expect(renew).toHaveBeenCalledTimes(2);
});
it('looks again a few seconds after the first failure, then every minute', async () => {
  const renew = vi.fn(async (): Promise<boolean> => Promise.reject(new TypeError('Failed to fetch')));
  const { renewNow, pass } = start(renew);
  renewNow();
  await vi.advanceTimersByTimeAsync(6000);
  expect(renew).toHaveBeenCalledTimes(2);
  await vi.advanceTimersByTimeAsync(40_000);
  expect(renew).toHaveBeenCalledTimes(2);
  await pass(2);
  expect(renew).toHaveBeenCalledTimes(4);
});
it('looks at once after the clock of the device was set back', async () => {
  const renew = vi.fn(done);
  const { pass } = start(renew);
  vi.setSystemTime(100 * MINUTE);
  await pass(1);
  vi.setSystemTime(10 * MINUTE);
  await pass(1);
  expect(renew).toHaveBeenCalledTimes(2);
});
it('looks at once on request, but only once at a time', async () => {
  let finish!: () => void;
  const renew = vi.fn(
    () =>
      new Promise<boolean>(end => {
        finish = () => end(true);
      })
  );
  const { renewNow, pass } = start(renew);
  renewNow();
  renewNow();
  await pass(20);
  expect(renew).toHaveBeenCalledTimes(1);
  finish();
  await pass(4);
  renewNow();
  expect(renew).toHaveBeenCalledTimes(2);
});
it('schedules no timers and runs no renewals after stop(), even if an in-flight renewal rejects', async () => {
  let failInFlight!: (error: Error) => void;
  const renew = vi.fn(
    () =>
      new Promise<boolean>((_, reject) => {
        failInFlight = reject;
      })
  );
  const renewal = createRenewal({ now: Date.now, renew });
  renewal.renewNow();
  expect(renew).toHaveBeenCalledTimes(1);

  renewal.stop();
  failInFlight(new TypeError('Failed to fetch'));
  await vi.advanceTimersByTimeAsync(10_000);
  expect([renew.mock.calls.length, vi.getTimerCount()]).toEqual([1, 0]);

  vi.advanceTimersByTime(10 * MINUTE);
  renewal.renewIfDue();
  renewal.renewNow();
  expect(renew).toHaveBeenCalledTimes(1);
});
