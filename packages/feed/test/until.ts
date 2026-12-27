import { vi } from 'vitest';

/** Waits until a check passes. */
export const until = <T>(check: () => T | Promise<T>): Promise<T> => vi.waitFor(check, { interval: 1 });
