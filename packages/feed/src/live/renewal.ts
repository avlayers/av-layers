/** Looks for newer runs from time to time. */
interface RenewalOptions {
  readonly now: () => number;
  readonly renew: () => Promise<void>;
  /** Hears how it went: without an error when somebody answered. */
  readonly report: (error?: unknown) => void;
}
/** How often, and how soon after a failure, ms. */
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
  /** Looks at once. Only one look runs at a time. */
  function look(): void {
    if (isLooking) return;
    isLooking = true;
    renew().then(
      () => end(EVERY_MS),
      (error: unknown) => end(AGAIN_MS, error)
    );
  }
  return {
    look,
    /** Looks when it is time. Called as often as one likes. */
    lookInTime(): void {
      const waited = now() - last;
      /* below 0 the clock of the phone was put back: then nobody knows how long it has been */
      if (waited < 0 || waited >= pause) look();
    }
  };
}
