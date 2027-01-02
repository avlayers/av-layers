/** Wind on the map as moving trails. */
import { clamp } from '@av/air/math';
import { Flow, type Rect, type Stage } from '@av/map';
import { dataVersion, isStill, nextFrame, S } from '@av/state';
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
let flow: Flow | null = null;
/** Size and style the trails were made for. */
let made = '';
let seen: Seen | null = null;
/** Part of the canvas that still holds the reduced-motion picture, px. */
let kept: Rect | null = null;
/** Cancels the next step of the trails. */
let cancel: (() => void) | null = null;

const isWanted = (): boolean => S.map.wind && S.map.flow && !S.relief;
/** Nothing moves below a page either. */
const isCovered = (): boolean => S.full !== null || isMapHidden();
/** Least time between two steps, ms, for screens with 120 frames in a second, and the longest that a step counts, for example after a pause. */
const STEP_MS = { least: 12, most: 50 };
let stepped = 0;
function tick(c: CanvasRenderingContext2D, now: number): void {
  cancel = null;
  if (!isWanted() || isCovered() || !flow || isStill()) return;
  if (now - stepped > STEP_MS.least) {
    flow.step(c, Math.min(now - stepped, STEP_MS.most));
    stepped = now;
  }
  cancel = nextFrame(next => tick(c, next));
}
/** The trails of another hour or height stay for a moment while the wind loads. */
const stay = createStay();
const mayStay = (stage: Stage): boolean =>
  !!flow && isWanted() && windReading().state === 'loading' && stay.mayGoOn(() => stage.redraw());
function stop(): void {
  stay.end();
  cancel?.();
  cancel = null;
  flow = null;
  seen = null;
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
  stage.clear('flow');
  stage.sheet('flow').canvas.toggleAttribute('data-behind', isBehind);
  return new Flow(w, h, look);
}
/** Moves the trails with the map, or clears them after a zoom. Returns whether the map moved. */
function follow(stage: Stage, trails: Flow, { x, y, k }: Seen): boolean {
  if (!seen) return true;
  if (seen.k !== k) {
    stage.clear('flow');
    return true;
  }
  const [dx, dy] = [x - seen.x, y - seen.y];
  if (Math.hypot(dx, dy) <= STILL) return false;
  const { w, h } = stage.size;
  const c = stage.sheet('flow');
  trails.shift(dx, dy);
  c.save();
  c.globalCompositeOperation = 'copy';
  c.drawImage(c.canvas, dx, dy, w, h);
  c.restore();
  if (kept) {
    const [left, top, right, bottom] = kept;
    kept = [clamp(left + dx, 0, w), clamp(top + dy, 0, h), clamp(right + dx, 0, w), clamp(bottom + dy, 0, h)];
  }
  return true;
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
/** Draws the reduced-motion picture: full on wind/zoom/size/style changes, or only newly exposed strips at rest. */
function drawStill(stage: Stage, trails: Flow, wind: WindAt, now: Seen): void {
  /* A pan changes the sampling grid without changing the forecast. Keep the overlapping picture. */
  const full = seen?.k !== now.k || (seen.wind !== wind && seen.key !== now.key);
  const { w, h } = stage.size;
  const box = full ? null : kept;
  const [bw, bh] = box ? [box[2] - box[0], box[3] - box[1]] : [0, 0];
  if (box && (stage.busy || (bw === w && bh === h))) return;
  trails.setGrid(gridOf(stage, wind));
  const c = stage.sheet('flow');
  const clip = bw > 0 && bh > 0;
  if (clip) {
    c.save();
    c.beginPath();
    c.rect(0, 0, w, h);
    c.rect(box![0], box![1], bw, bh);
    c.clip('evenodd');
  }
  trails.still(c);
  if (clip) c.restore();
  kept = [0, 0, w, h];
}
export function drawFlow(stage: Stage, style: MapStyle): void {
  const wind = isWanted() ? windNow(stage) : null;
  if (!stage.size.w || !(wind || mayStay(stage))) {
    stop();
    stage.clear('flow');
    return;
  }
  flow = flowFor(stage, style);
  /* Measuring the stage when the land arrives also erases a still picture of this same view. */
  if (stage.isBlank('flow')) seen = null;
  const [x, y] = stage.at(0, 0);
  const now: Seen = {
    x,
    y,
    k: stage.view.k,
    wind,
    key: wind && isStill() ? [heightKey(), mapMoment(), S.model, dataVersion()].join() : ''
  };
  const isMoved = follow(stage, flow, now);
  if (isStill()) {
    if (wind) drawStill(stage, flow, wind, now);
  } else {
    if (wind && (isMoved || seen?.wind !== wind || kept)) flow.setGrid(gridOf(stage, wind));
    kept = null;
    if (wind && !isCovered()) {
      /* A zoom marks the sheet blank even while the animation holds its context. */
      const c = stage.sheet('flow');
      cancel ??= nextFrame(at => tick(c, at));
    }
  }
  if (wind) stay.end();
  seen = now;
}
