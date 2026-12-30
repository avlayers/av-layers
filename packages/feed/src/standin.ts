/** A fallback hour can outlive its run in the catalogue, including on a launch page. */
import type { Hour } from '@av/sky';

const withdrawn = new WeakMap<Hour, () => boolean>();

/** Keep the run's withdrawal check with the hour, without holding its frames. */
export function fromRun(hour: Hour | null, isWithdrawn: () => boolean): Hour | null {
  if (hour) withdrawn.set(hour, isWithdrawn);
  return hour;
}

/** A previously read hour can stand in while another loads unless its source was withdrawn. */
export const standIn = (hour: Hour | null | undefined): Hour | undefined =>
  hour && !withdrawn.get(hour)?.() ? hour : undefined;
