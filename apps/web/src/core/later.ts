/** A part of the app that arrives on its first use. Without a signal it may not: the app says so and asks again the next time. */
import { render } from './frames.ts';
import { sorry } from './run.ts';

export interface Later<T> {
  readonly load: () => Promise<T>;
  value: T | null;
  asked: boolean;
}
export const later = <T>(load: () => Promise<T>): Later<T> => ({ load, value: null, asked: false });

/** The part, or null while it is on its way; the screen draws again when it is here. `without` leaves the place that needed it. */
export function bring<T>(part: Later<T>, without: () => void): T | null {
  if (!part.value && !part.asked) {
    part.asked = true;
    part.load().then(
      value => {
        part.value = value;
        render();
      },
      () => {
        part.asked = false;
        without();
        sorry('off', 'It did not load');
      }
    );
  }
  return part.value;
}
