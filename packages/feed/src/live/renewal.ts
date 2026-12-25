/** Looks for newer runs at intervals. */
interface RenewalOptions {
  readonly now: () => number;
  /** Resolves to false if it has to look again soon. */
  readonly renew: () => Promise<boolean>;
  /** Called with the result; without an error if there was a response. */
  readonly report: (error?: unknown) => void;
}
/** Interval, and pause after an incomplete result, ms. The first repeat after a failure is earlier: a phone that wakes up connects late. */
const EVERY_MS = 5 * 60_000;
const AGAIN_MS = 60_000;
const SOON_MS = 5000;
export function createRenewal({ now, renew, report }: RenewalOptions) {
  let isLooking = false;
  let last = now();
  let pause = EVERY_MS;
  let hasFailed = false;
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
      isComplete => {
        hasFailed = false;
        end(isComplete ? EVERY_MS : AGAIN_MS);
      },
      (error: unknown) => {
        if (!hasFailed) setTimeout(renewNow, SOON_MS);
        hasFailed = true;
        end(AGAIN_MS, error);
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
    }
  };
}
