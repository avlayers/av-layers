/**
 * The animation frame. Every frame runs the steps of all animations and then draws once: the whole app after a change of the state (`render`),
 * or only the parts that follow a movement (`beat`).
 */
type Step = (now: number) => void;
let steps: Step[] = [];
let isScheduled = false;
let needsDraw = false;
let needsBeat = false;
let draw: () => void = () => {};
const followers = new Set<() => void>();

const hasFrames = (): boolean => typeof requestAnimationFrame === 'function';
/** Draws without waiting for the frame. iOS opens the keyboard only for a field that gets the focus within the event of the tap. */
export function drawNow(): void {
  const [whole, parts] = [needsDraw, needsBeat];
  needsDraw = false;
  needsBeat = false;
  if (whole) draw();
  else if (parts) for (const follow of followers) follow();
}
function frame(now: number): void {
  const due = steps;
  steps = [];
  try {
    for (const step of due) step(now);
    drawNow();
  } finally {
    isScheduled = false;
    if (steps.length || needsDraw || needsBeat) schedule();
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
export function beat(): void {
  needsBeat = true;
  schedule();
}
/** Calls back for every `beat`. Returns a function that stops it. */
export function onBeat(follow: () => void): () => void {
  followers.add(follow);
  return () => {
    followers.delete(follow);
  };
}
export function nextFrame(step: Step): void {
  steps.push(step);
  schedule();
}
