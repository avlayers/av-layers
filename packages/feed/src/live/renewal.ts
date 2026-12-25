/** Looks for newer runs at intervals. */
interface RenewalOptions {
  readonly now: () => number;
  readonly renew: () => Promise<void>;
  /** Called with the result; without an error if there was a response. */
  readonly report: (error?: unknown) => void;
}
/** Interval, and pause after a failure, ms. */
const EVERY_MS = 5 * 60_000;
const AGAIN_MS = 60_000;
export function createRenewal({ now, renew, report }: RenewalOptions) {
  let isLooking = false;
  let last = now();
  let pause = EVERY_MS;
  const end = (after: number, error?: unknown): void => {
    isLooking = false;
    last = now();
    pause = after;
    report(error);
  };
  /** Looks now. Only one request runs at a time. */
  function renewNow(): void {
    if (isLooking) return;
    isLooking = true;
    renew().then(
      () => end(EVERY_MS),
      (error: unknown) => end(AGAIN_MS, error)
    );
  }
  return {
    renewNow,
    /** Looks if the interval is over. Can be called at any time. */
    renewIfDue(): void {
      const waited = now() - last;
      /* a negative age means that the clock of the device was changed, so the age is not known */
      if (waited < 0 || waited >= pause) renewNow();
    }
  };
}
