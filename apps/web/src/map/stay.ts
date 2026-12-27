/** What is on the map stays for a moment while another hour of its day loads, so it does not flash in a drag over the hours. */

/** ms. */
const LONGEST = 300;
interface Stay {
  /** Whether it may still stay. Draws again when its time is over. */
  mayGoOn(redraw: () => void): boolean;
  /** The hour has loaded. */
  end(): void;
}
export function createStay(): Stay {
  let until: number | null = null;
  return {
    mayGoOn(redraw) {
      if (until === null) {
        until = performance.now() + LONGEST;
        setTimeout(redraw, LONGEST);
      }
      return performance.now() < until;
    },
    end() {
      until = null;
    }
  };
}
