import { vi } from 'vitest';

const nextTurn = setImmediate;

/** `vi.waitFor` without its real 50 ms sleeps: each round advances fake timers 50 ms and yields one event-loop turn. */
export async function until<T>(check: () => T, timeoutMs = 1000): Promise<T> {
  for (let elapsed = 50; ; elapsed += 50) {
    if (vi.isFakeTimers()) vi.advanceTimersByTime(50);
    try { return check(); } catch (error) { if (elapsed >= timeoutMs) throw error; }
    await new Promise(resolve => nextTurn(resolve));
  }
}
