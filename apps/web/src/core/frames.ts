/**
 * One frame of the screen. Everything that moves takes its step, then the screen is drawn once: all of it after a change of the state (`render`),
 * or only what follows a movement (`beat`): time under a finger, the pane, the days sliding past.
 */
type Step = (now: number) => void;
let steps: Step[] = [];
let isAsked = false;
let isDraw = false;
let isBeat = false;
let paint: () => void = () => {};
const followers = new Set<() => void>();

const hasFrames = (): boolean => typeof requestAnimationFrame === 'function';
/** Draws at once what was asked for, while the tap that asked still counts: only then an iPhone opens its keyboard for a field. */
export function drawNow(): void {
  const [all, some] = [isDraw, isBeat];
  isDraw = false;
  isBeat = false;
  if (all) paint();
  else if (some) for (const follow of followers) follow();
}
function frame(now: number): void {
  const due = steps;
  steps = [];
  try {
    for (const step of due) step(now);
    drawNow();
  } finally {
    isAsked = false;
    if (steps.length || isDraw || isBeat) ask();
  }
}
function ask(): void {
  if (isAsked) return;
  isAsked = true;
  if (hasFrames()) requestAnimationFrame(frame);
  else queueMicrotask(() => frame(0));
}

/** What draws the whole screen. */
export function drawWith(draw: () => void): void {
  paint = draw;
}
export function render(): void {
  isDraw = true;
  ask();
}
export function beat(): void {
  isBeat = true;
  ask();
}
/** What has to follow a movement between two whole draws. */
export function onBeat(follow: () => void): () => void {
  followers.add(follow);
  return () => {
    followers.delete(follow);
  };
}
/** A step in the next frame. */
export function nextFrame(step: Step): void {
  steps.push(step);
  ask();
}
