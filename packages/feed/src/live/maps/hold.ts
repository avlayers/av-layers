/** What an answer takes out of the shared memory, tiles and winds, and gives back all at once. */
import { isBlank, type Blank } from '../../reading.ts';

/** Takes note of one more thing to give back. */
export type Hold = (free: () => void) => void;
export interface Held<T> {
  readonly value: T;
  readonly free: () => void;
}
/** Runs a load. When it breaks off or finds nothing all that it took goes back, and what it still takes later goes back at once. */
export async function holding<T>(load: (hold: Hold) => Promise<T | Blank>): Promise<Held<T> | Blank> {
  const taken: (() => void)[] = [];
  let isOver = false;
  const free = (): void => {
    isOver = true;
    for (const giveBack of taken.splice(0)) giveBack();
  };
  try {
    const value = (await load(giveBack => {
      if (isOver) giveBack();
      else taken.push(giveBack);
    })) as T | Blank;
    if (!isBlank(value)) return { value, free };
    free();
    return value;
  } catch (error) {
    free();
    throw error;
  }
}
