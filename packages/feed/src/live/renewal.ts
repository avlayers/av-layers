/** Looks for newer runs at intervals. */
import { MINUTE_MS } from '@av/air/math';
interface RenewalOptions {
  readonly now: () => number;
  /** A wakeup between network checks can still see another tab’s withdrawals. */
  readonly checkDevice?: (() => Promise<void> | undefined) | undefined;
  /** Resolves to false if it has to look again soon. */
  readonly renew: () => Promise<boolean>;
}
/** Interval, and pause after an incomplete result, ms. The first repeat after a failure is earlier: a phone that wakes up connects late. */
const EVERY_MS = 5 * MINUTE_MS;
const AGAIN_MS = MINUTE_MS;
const SOON_MS = 5000;
export function createRenewal({ now, renew, checkDevice }: RenewalOptions) {
  let isLooking = false;
  let stopped = false;
  let last = now();
  let pause = EVERY_MS;
  let hasFailed = false;
  let soon: ReturnType<typeof setTimeout> | undefined;
  const end = (after: number): void => {
    isLooking = false;
    last = now();
    pause = after;
  };
  /** Looks now. Only one request runs at a time. */
  function renewNow(): void {
    if (stopped) return;
    if (isLooking) return void checkDevice?.();
    clearTimeout(soon);
    isLooking = true;
    renew().then(
      isComplete => {
        if (stopped) return;
        hasFailed = false;
        end(isComplete ? EVERY_MS : AGAIN_MS);
      },
      () => {
        if (stopped) return;
        if (!hasFailed) soon = setTimeout(renewNow, SOON_MS);
        hasFailed = true;
        end(AGAIN_MS);
      }
    );
  }
  return {
    renewNow,
    /** Looks if the interval is over. Can be called at any time. */
    renewIfDue(): void {
      const waited = now() - last;
      /* a negative age means that the clock of the device was changed, so the age is not known */
      if (waited < 0 || waited >= pause) renewNow();
      else if (!stopped) void checkDevice?.();
    },
    stop(): void {
      stopped = true;
      clearTimeout(soon);
    }
  };
}
