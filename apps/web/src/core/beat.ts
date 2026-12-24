/** A beat is one frame in which something moves between two full renders: time under a finger, the pane, the camera. */
const listeners = new Set<() => void>();
export const onBeat = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
export const beat = (): void => {
  for (const listener of listeners) listener();
};
