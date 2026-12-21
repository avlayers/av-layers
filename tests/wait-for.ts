import { vi } from 'vitest';

/** In-memory fakes settle in a few turns. Keep Vitest's timeout and assertion diagnostics. */
export function waitFor<T>(check: () => T | Promise<T>, timeout?: number) {
  return vi.waitFor(check, { interval: 2, timeout });
}
