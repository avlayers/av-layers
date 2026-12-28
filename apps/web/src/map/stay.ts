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
  let timer: ReturnType<typeof setTimeout> | null = null;
  const clear = (): void => {
    if (timer !== null) clearTimeout(timer);
    timer = null;
    until = null;
  };
  return {
    mayGoOn(redraw) {
      if (until === null) {
        until = performance.now() + LONGEST;
        timer = setTimeout(() => {
          timer = null;
          until = -Infinity;
          redraw();
        }, LONGEST);
      }
      if (performance.now() < until) return true;
      clear();
      return false;
    },
    end: clear
  };
}
