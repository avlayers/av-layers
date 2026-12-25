/** Parts of the app that load on first use. */
import { render } from './frames.ts';
import { toastError } from './run.ts';

export interface Lazy<T> {
  readonly load: () => Promise<T>;
  value: T | null;
  isLoading: boolean;
}
export const lazy = <T>(load: () => Promise<T>): Lazy<T> => ({ load, value: null, isLoading: false });

/** The part, or null while it is loading. If it fails, `close` leaves the view that needs it, and the next use tries again. */
export function loaded<T>(part: Lazy<T>, close: () => void): T | null {
  if (!part.value && !part.isLoading) {
    part.isLoading = true;
    part.load().then(
      value => {
        part.value = value;
        render();
      },
      () => {
        part.isLoading = false;
        close();
        toastError('off', "That didn't load");
      }
    );
  }
  return part.value;
}
