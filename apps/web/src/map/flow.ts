/** Wind on the map as moving trails. */
import { clamp } from '@av/air/math';
import { Flow, type Rect, type Stage } from '@av/map';
import { dataVersion, isStill, S } from '@av/state';
import type { MapStyle } from '@av/tokens';
import { isMapHidden } from '../parts/pane/index.ts';
import { heightKey, windNow, windReading } from './fields.ts';
import { createStay } from './stay.ts';
import { mapMoment } from './tools.ts';

/** Pixels between two samples of the wind. */
const CELL = 36;
/** A move of the map smaller than this is none, px. */
const STILL = 0.01;

type WindAt = NonNullable<ReturnType<typeof windNow>>;
/** View and wind of the last frame. */
interface Seen {
  readonly x: number;
  readonly y: number;
  readonly k: number;
  readonly wind: WindAt | null;
  readonly key: string;
}
/** Identifies the displayed wind by height, moment, model and data version. */
const windKey = (): string => `${heightKey()}|${mapMoment()}|${S.model ?? ''}|${dataVersion()}`;
let flow: Flow | null = null;
/** Size and style the trails were made for. */
let made = '';
let seen: Seen | null = null;
/** Part of the canvas that still holds the reduced-motion picture, px. */
let kept: Rect | null = null;
let frame = 0;

const isWanted = (): boolean => S.map.wind && S.map.flow && !S.relief;
/** Nothing moves below a page either. */
const isCovered = (): boolean => S.full !== null || isMapHidden();
/** Least time between two steps, ms, for screens with 120 frames in a second, and the longest that a step counts, for example after a pause. */
const STEP_MS = { least: 12, most: 50 };
let stepped = 0;
function tick(c: CanvasRenderingContext2D, now: number): void {
  frame = 0;
  if (!isWanted() || isCovered() || !flow || isStill()) return;
  if (now - stepped > STEP_MS.least) {
    flow.step(c, Math.min(now - stepped, STEP_MS.most));
    stepped = now;
  }
  frame = requestAnimationFrame(next => tick(c, next));
}
/** The trails of another hour or height stay for a moment while the wind loads. */
const stay = createStay();
const mayStay = (stage: Stage): boolean =>
  !!flow && isWanted() && windReading().state === 'loading' && stay.mayGoOn(() => stage.redraw());
function stop(): void {
  stay.end();
  cancelAnimationFrame(frame);
  frame = 0;
  flow = null;
  seen = null;
  kept = null;
  made = '';
}
function flowFor(stage: Stage, style: MapStyle): Flow {
  const { w, h } = stage.size;
  /* less prominent behind barbs or numbers */
  const isBehind = S.map.marks || S.map.numbers;
  const look = isBehind ? style.flow.behind : style.flow.alone;
  const key = [w, h, look.color, isBehind].join();
  if (flow && key === made) return flow;
  made = key;
  seen = null;
  kept = null;
  stage.clear('flow');
  stage.sheet('flow').canvas.toggleAttribute('data-behind', isBehind);
  return new Flow(w, h, look);
}
function shift(stage: Stage, trails: Flow, dx: number, dy: number): void {
  const { w, h } = stage.size;
  const c = stage.sheet('flow');
  trails.shift(dx, dy);
  c.save();
  c.globalCompositeOperation = 'copy';
  c.drawImage(c.canvas, dx, dy, w, h);
  c.restore();
  if (kept) {
    const [x0, y0, x1, y1] = kept;
    kept = [clamp(x0 + dx, 0, w), clamp(y0 + dy, 0, h), clamp(x1 + dx, 0, w), clamp(y1 + dy, 0, h)];
  }
}
/** The wind on a grid of the screen, where down is south. */
function gridOf(stage: Stage, wind: WindAt) {
  const { w, h } = stage.size;
  const nx = Math.ceil(w / CELL) + 2;
  const ny = Math.ceil(h / CELL) + 2;
  const u = new Float32Array(nx * ny);
  const v = new Float32Array(nx * ny);
  for (let n = 0; n < nx * ny; n++) {
    const [east, north] = wind(...stage.toWorld((n % nx) * CELL, Math.floor(n / nx) * CELL)) ?? [NaN, NaN];
    u[n] = east;
    v[n] = -north;
  }
  return { nx, ny, gap: CELL, u, v };
}
/** Moves the trails with the map, or clears them after a zoom. Returns whether the map moved. */
function follow(stage: Stage, trails: Flow, { x, y, k }: Seen): boolean {
  if (!seen) return true;
  if (seen.k !== k) {
    kept = null;
    stage.clear('flow');
    return true;
  }
  const [dx, dy] = [x - seen.x, y - seen.y];
  if (Math.hypot(dx, dy) <= STILL) return false;
  shift(stage, trails, dx, dy);
  return true;
}
/** Fills only the strips outside the kept rectangle, leaving shifted trails in place. */
function fillStrips(c: CanvasRenderingContext2D, trails: Flow, w: number, h: number, [x0, y0, x1, y1]: Rect): void {
  if (x0 >= x1 || y0 >= y1) {
    trails.still(c);
    return;
  }
  c.save();
  c.beginPath();
  if (y0 > 0) c.rect(0, 0, w, y0);
  if (y1 < h) c.rect(0, y1, w, h - y1);
  if (x0 > 0) c.rect(0, y0, x0, y1 - y0);
  if (x1 < w) c.rect(x1, y0, w - x1, y1 - y0);
  c.clip();
  trails.still(c);
  c.restore();
}
function drawStill(stage: Stage, trails: Flow, wind: WindAt, isNewWind: boolean): void {
  const { w, h } = stage.size;
  const isFull = !kept || isNewWind;
  if (!isFull) {
    const [x0, y0, x1, y1] = kept!;
    if (stage.busy || (x0 === 0 && y0 === 0 && x1 === w && y1 === h)) return;
  }
  trails.setGrid(gridOf(stage, wind));
  const c = stage.sheet('flow');
  if (isFull) trails.still(c);
  else fillStrips(c, trails, w, h, kept!);
  kept = [0, 0, w, h];
}
export function drawFlow(stage: Stage, style: MapStyle): void {
  const wind = isWanted() ? windNow() : null;
  if (!stage.size.w || !(wind || mayStay(stage))) {
    stop();
    stage.clear('flow');
    return;
  }
  flow = flowFor(stage, style);
  const [x, y] = stage.at(0, 0);
  const now: Seen = { x, y, k: stage.view.k, wind, key: wind ? windKey() : '' };
  const isMoved = follow(stage, flow, now);
  if (isStill()) {
    if (wind) drawStill(stage, flow, wind, seen?.key !== now.key);
  } else {
    if (wind && (isMoved || seen?.wind !== wind || kept !== null)) flow.setGrid(gridOf(stage, wind));
    kept = null;
    if (!isCovered() && !frame) {
      const c = stage.sheet('flow');
      frame = requestAnimationFrame(at => tick(c, at));
    }
  }
  if (wind) stay.end();
  seen = now;
}
