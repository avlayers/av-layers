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
/** Called as often as one likes. Only one look runs at a time. */
export function createRenewal({ now, renew, report }: RenewalOptions): () => void {
  let isLooking = false;
  let last = now();
  let pause = EVERY_MS;
  return () => {
    const waited = now() - last;
    /* below 0 the clock of the phone was put back: then nobody knows how long it has been */
    if (isLooking || (waited >= 0 && waited < pause)) return;
    isLooking = true;
    const end = (after: number, error?: unknown): void => {
      isLooking = false;
      last = now();
      pause = after;
      report(error);
    };
    renew().then(
      () => end(EVERY_MS),
      (error: unknown) => end(AGAIN_MS, error)
    );
  };
}
