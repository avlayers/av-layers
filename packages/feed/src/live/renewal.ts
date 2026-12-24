/** Looks for newer runs from time to time. */
interface RenewalOptions {
  readonly now: () => number;
  readonly renew: () => Promise<void>;
}
/** How often, and how soon after a failure, ms. */
const EVERY_MS = 5 * 60_000;
const AGAIN_MS = 60_000;
/** Called as often as one likes. Only one look runs at a time. */
export function createRenewal({ now, renew }: RenewalOptions): () => void {
  let next = now() + EVERY_MS;
  return () => {
    if (now() < next) return;
    next = Infinity;
    renew().then(
      () => {
        next = now() + EVERY_MS;
      },
      () => {
        next = now() + AGAIN_MS;
      }
    );
  };
}
