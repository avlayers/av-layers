/** Wind that flows over the map. */
import { Flow, type Stage } from '@av/map';
import { shownT } from '../core/clockwork.ts';
import { calm } from '../core/motion.ts';
import { S } from '../core/state.ts';
import { heightKey, stamp, windNow } from './fields.ts';
import { shownLayer } from './layers.ts';

/** Pixels between two samples of the wind. */
const CELL = 36;
/** A move of the map smaller than this is none, px. */
const STILL = 0.01;
const DARK_LINES = { line: 'rgba(21,48,79,.86)', edge: 'rgba(255,255,255,.7)' };
const PALE_LINES = { line: '#fff', edge: 'rgba(21,48,79,.42)' };

type WindAt = NonNullable<ReturnType<typeof windNow>>;
/** Where the map stood and what blew when the trails were drawn last. */
interface Seen {
  readonly x: number;
  readonly y: number;
  readonly k: number;
  readonly wind: string;
}
let flow: Flow | null = null;
/** What the trails were made for. */
let made = '';
let seen: Seen | null = null;
let frame = 0;

const isWanted = (): boolean => S.map.wind && S.map.flow && !S.relief;
/** Under a page, or a pane up to the top, the trails wait where they are. */
const isCovered = (): boolean => S.full !== null || S.tall;
/** Trails move at most this often, so they flow no faster on a screen that draws more frames, ms. */
const STEP_MS = 12;
let stepped = 0;
/** Moves the trails; stops by itself when nobody sees them. */
function tick(c: CanvasRenderingContext2D, now: number): void {
  frame = 0;
  if (!isWanted() || isCovered() || !flow || calm()) return;
  if (now - stepped > STEP_MS) {
    stepped = now;
    flow.step(c);
  }
  frame = requestAnimationFrame(next => tick(c, next));
}
function stop(): void {
  cancelAnimationFrame(frame);
  frame = 0;
  flow = null;
  seen = null;
  made = '';
}
/** With barbs or numbers in front of it the wind steps back. */
function flowFor(stage: Stage, isPale: boolean): Flow {
  const { w, h } = stage.size;
  const isBehind = S.map.marks || S.map.numbers;
  const key = [w, h, isPale, isBehind].join();
  if (flow && key === made) return flow;
  made = key;
  seen = null;
  stage.clear('flow').canvas.style.setProperty('opacity', isBehind ? '.6' : '1');
  return new Flow(w, h, { ...(isPale ? PALE_LINES : DARK_LINES), width: isBehind ? 1.3 : 1.7 });
}
/** The map was dragged: trails move with the air they are in. */
function shift(stage: Stage, trails: Flow, dx: number, dy: number): void {
  const { w, h } = stage.size;
  const c = stage.sheet('flow');
  trails.shift(dx, dy);
  c.save();
  c.globalCompositeOperation = 'copy';
  c.drawImage(c.canvas, dx, dy, w, h);
  c.restore();
}
/** The wind on a small grid of pixels; down on the screen is south. */
function gridOf(stage: Stage, wind: WindAt) {
  const { w, h } = stage.size;
  const nx = Math.ceil(w / CELL) + 2;
  const ny = Math.ceil(h / CELL) + 2;
  const u = new Float32Array(nx * ny);
  const v = new Float32Array(nx * ny);
  for (let n = 0; n < nx * ny; n++) {
    const [east, north] = wind(...stage.back((n % nx) * CELL, Math.floor(n / nx) * CELL)) ?? [NaN, NaN];
    u[n] = east;
    v[n] = -north;
  }
  return { nx, ny, gap: CELL, u, v };
}
export function drawFlow(stage: Stage, isDark: boolean): void {
  const wanted = isWanted();
  const wind = wanted ? windNow() : null;
  stage.show('flow', wanted);
  if (!wind || !stage.size.w) {
    stop();
    if (wanted) stage.clear('flow');
    return;
  }
  flow = flowFor(stage, isDark || shownLayer() !== null);
  const [x, y] = stage.at(0, 0);
  const now: Seen = { x, y, k: stage.view.k, wind: [heightKey(), shownT().toFixed(2), stamp()].join() };
  const isMoved = !seen || seen.k !== now.k || Math.hypot(seen.x - x, seen.y - y) > STILL;
  if (seen && seen.k !== now.k) stage.clear('flow');
  else if (seen && isMoved) shift(stage, flow, x - seen.x, y - seen.y);
  if (isMoved || seen?.wind !== now.wind) {
    flow.setGrid(gridOf(stage, wind));
    if (calm()) flow.still(stage.sheet('flow'));
  }
  seen = now;
  if (!calm() && !isCovered() && !frame) frame = requestAnimationFrame(at => tick(stage.sheet('flow'), at));
}
