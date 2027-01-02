/**
 * The animation frame. Every frame runs the steps of all animations and then draws once: the whole app after a change of the state (`render`),
 * or only the parts that follow a movement (`beat`).
 */
type Step = (now: number) => void;
/** Where something moves: only on the page, such as the pane, or also on the map. */
type Place = 'page' | 'map';
type Follow = (place: Place) => void;
let steps: Step[] = [];
let isScheduled = false;
let needsDraw = false;
let beats: Place | null = null;
let draw: () => void = () => {};
const followers = new Set<Follow>();

export const hasFrames = (): boolean => typeof requestAnimationFrame === 'function';
/** Draws without waiting for the frame. iOS opens the keyboard only for a field that gets the focus within the event of the tap. */
export function drawNow(): void {
  const [whole, place] = [needsDraw, beats];
  needsDraw = false;
  beats = null;
  if (whole) draw();
  else if (place) for (const follow of followers) follow(place);
}
/** Runs every step and draws even after one throws, then throws the first error. */
function frame(now: number): void {
  const due = steps;
  steps = [];
  due.push(drawNow);
  let failure: { readonly error: unknown } | undefined;
  try {
    for (const step of due)
      try {
        step(now);
      } catch (error) {
        failure ??= { error };
      }
    if (failure) throw failure.error;
  } finally {
    isScheduled = false;
    if (steps.length || needsDraw || beats) schedule();
  }
}
function schedule(): void {
  if (isScheduled) return;
  isScheduled = true;
  if (hasFrames()) requestAnimationFrame(frame);
  else queueMicrotask(() => frame(0));
}

export function setDraw(drawAll: () => void): void {
  draw = drawAll;
}
export function render(): void {
  needsDraw = true;
  schedule();
}
export function beat(place: Place = 'map'): void {
  if (beats !== 'map') beats = place;
  schedule();
}
/** Calls back for every `beat`. Returns a function that stops it. */
export function onBeat(follow: Follow): () => void {
  followers.add(follow);
  return () => {
    followers.delete(follow);
  };
}
/** Runs a step in the next frame. Returns a function that cancels it, also once the frame has begun. */
export function nextFrame(step: Step): () => void {
  let isCancelled = false;
  steps.push(now => {
    if (!isCancelled) step(now);
  });
  schedule();
  return () => {
    isCancelled = true;
  };
}
