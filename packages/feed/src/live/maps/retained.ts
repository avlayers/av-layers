/** The tiles and winds that an answer holds in the shared memory, released together. */
import { isBlank, type Blank } from '../../reading.ts';

/** Adds something to release. `isVisible` is false while it loads ahead of the screen: its tiles then come after those of the screen. */
export type Hold = ((free: () => void) => void) & {
  readonly isVisible?: boolean;
  readonly onPromote?: ((promote: () => void) => void) | undefined;
};
export interface Retained<T> {
  readonly value: T;
  readonly release: () => void;
}
/** Runs a load. If it fails or finds nothing, everything it holds is released, also what it adds later. */
export async function loadRetained<T>(
  load: (hold: Hold) => Promise<T | Blank>,
  isVisible = true,
  onPromote?: Hold['onPromote']
): Promise<Retained<T> | Blank> {
  const held: (() => void)[] = [];
  let isOver = false;
  const free = (): void => {
    isOver = true;
    for (const giveBack of held.splice(0)) giveBack();
  };
  try {
    const hold: Hold = Object.assign(
      (giveBack: () => void): void => {
        if (isOver) giveBack();
        else held.push(giveBack);
      },
      { isVisible, onPromote: isVisible ? undefined : onPromote }
    );
    const value = (await load(hold)) as T | Blank;
    if (!isBlank(value)) return { value, release: free };
    free();
    return value;
  } catch (error) {
    free();
    throw error;
  }
}
