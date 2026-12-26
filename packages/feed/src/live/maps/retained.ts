/** The tiles and winds that an answer holds in the shared memory, released together. */
import { isBlank, type Blank } from '../../reading.ts';

/** Adds something to release. */
export type Hold = (free: () => void) => void;
export interface Retained<T> {
  readonly value: T;
  readonly release: () => void;
}
/** Runs a load. If it fails or finds nothing, everything it holds is released, also what it adds later. */
export async function loadRetained<T>(load: (hold: Hold) => Promise<T | Blank>): Promise<Retained<T> | Blank> {
  const held: (() => void)[] = [];
  let isOver = false;
  const free = (): void => {
    isOver = true;
    for (const giveBack of held.splice(0)) giveBack();
  };
  try {
    const value = (await load(giveBack => {
      if (isOver) giveBack();
      else held.push(giveBack);
    })) as T | Blank;
    if (!isBlank(value)) return { value, release: free };
    free();
    return value;
  } catch (error) {
    free();
    throw error;
  }
}
