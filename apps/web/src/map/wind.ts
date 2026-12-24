/** Wind on the map: lines that flow, marks in front of them, and the numbers of whatever colours the map. */
import {
  arrow,
  barb,
  edges,
  Flow,
  peaks,
  spread,
  type Rect,
  type Room,
  type Stage,
  type Value,
  writeNumber,
  writePeak,
  type MarkInk
} from '@av/map';
import { latLon } from '@av/pilot';
import { polar } from '@av/sky/math';
import { light } from '@av/tokens';
import { calm } from '../core/motion.ts';
import { feedVersion, U } from '../core/world.ts';
import { shownT } from '../core/clockwork.ts';
import { S } from '../core/state.ts';
import { valueReader, windNow } from './fields.ts';
import { LAYERS, shownLayer } from './layers.ts';

const CELL = 36;
const MARKS = 46;
const FONT = 'Inter, system-ui, sans-serif';
let flow: Flow | null = null;
let frame = 0;
let made = '';
let seen: { readonly x: number; readonly y: number; readonly k: number; readonly state: string } | null = null;

const wanted = (): boolean => S.map.wind && S.map.flow && !S.relief;
/** Moves the trails; stops by itself when nobody wants them. */
function tick(c: CanvasRenderingContext2D): void {
  frame = 0;
  if (!wanted() || !flow || calm()) return;
  if (!document.hidden && !S.full) flow.step(c);
  frame = requestAnimationFrame(() => tick(c));
}
export function drawFlow(stage: Stage, dark: boolean): void {
  const on = wanted();
  const wind = on ? windNow() : null;
  const { w, h } = stage.size;
  const c = stage.sheet('flow');
  stage.show('flow', on);
  if (!on || !wind || !w) {
    flow = null;
    made = '';
    seen = null;
    if (frame) cancelAnimationFrame(frame);
    frame = 0;
    if (on) stage.clear('flow');
    return;
  }
  const pale = dark || shownLayer() !== null;
  const behind = S.map.marks || S.map.numbers;
  const key = [w, h, pale, behind].join();
  const { height } = S.map;
  if (key !== made) {
    flow = new Flow(w, h, {
      line: pale ? '#fff' : 'rgba(21,48,79,.86)',
      edge: pale ? 'rgba(21,48,79,.42)' : 'rgba(255,255,255,.7)',
      width: behind ? 1.3 : 1.7
    });
    c.canvas.style.setProperty('opacity', behind ? '.6' : '1'); /* with barbs or numbers in front it steps back */
    made = key;
    seen = null;
    stage.clear('flow');
  }
  const [x, y] = stage.at(0, 0);
  const { k } = stage.view;
  const state = [
    height.kind,
    'metres' in height ? height.metres : '',
    shownT().toFixed(2),
    feedVersion(),
    S.model
  ].join();
  const moved = !seen || seen.k !== k || Math.abs(seen.x - x) > 0.01 || Math.abs(seen.y - y) > 0.01;
  if (seen && seen.k === k && moved) {
    /* the map was dragged: trails move with the air they are in */
    const dx = x - seen.x;
    const dy = y - seen.y;
    flow!.shift(dx, dy);
    c.save();
    c.globalCompositeOperation = 'copy';
    c.drawImage(c.canvas, dx, dy, w, h);
    c.restore();
  } else if (seen && seen.k !== k) stage.clear('flow');
  if (moved || seen?.state !== state) {
    const nx = Math.ceil(w / CELL) + 2;
    const ny = Math.ceil(h / CELL) + 2;
    const u = new Float32Array(nx * ny);
    const v = new Float32Array(nx * ny);
    for (let j = 0, n = 0; j < ny; j++)
      for (let i = 0; i < nx; i++, n++) {
        const blow = wind(...stage.back(i * CELL, j * CELL));
        u[n] = blow ? blow[0] : NaN;
        v[n] = blow ? -blow[1] : NaN;
      }
    flow!.setGrid({ nx, ny, gap: CELL, u, v });
    if (calm()) flow!.still(c);
  }
  seen = { x, y, k, state };
  if (!calm() && !frame) frame = requestAnimationFrame(() => tick(c));
}

export function drawMarks(stage: Stage, c: CanvasRenderingContext2D, dark: boolean): void {
  const wind = S.map.wind && S.map.marks ? windNow() : null;
  if (!wind) return;
  const pale = dark || shownLayer() !== null;
  const ink: MarkInk = { line: pale ? '#fff' : light.ink, halo: pale ? 'rgba(21,48,79,.62)' : 'rgba(255,255,255,.85)' };
  const south = latLon([stage.view.x, stage.view.y]).lat < 0;
  const format = U();
  c.lineCap = c.lineJoin = 'round';
  spread(stage.bounds(10), 1 / stage.view.k, MARKS, (x, y) => {
    const blow = wind(x, y);
    if (!blow) return;
    const [px, py] = stage.at(x, y);
    const { speed, from } = polar(blow[0], blow[1]);
    if (S.map.mark === 'arrow') arrow(c, px, py, blow[0], blow[1], ink);
    else barb(c, px, py, format.barb(speed), from, ink, south);
  });
}

/** What the numbers speak about: the colour if there is one, else the wind. */
interface Metric {
  readonly key: string;
  readonly at: (x: number, y: number) => number | null;
  readonly say: (v: number) => string;
  readonly least: number;
  readonly lows: boolean;
}
function metric(): Metric | null {
  const id = shownLayer();
  const info = id && LAYERS[id];
  if (id && info) {
    const at = valueReader(id);
    const first = info.scale().steps[0]!;
    return (
      at && {
        key: id,
        at,
        say: info.say ?? info.step,
        least: info.below || info.tone ? -Infinity : first * 0.5,
        lows: info.lows
      }
    );
  }
  const wind = S.map.wind ? windNow() : null;
  return (
    wind && {
      key: 'wind',
      at: (x, y) => {
        const blow = wind(x, y);
        return blow && Math.hypot(...blow);
      },
      say: v => U().wind(v),
      least: -1,
      lows: true
    }
  );
}
export function drawNumbers(stage: Stage, c: CanvasRenderingContext2D, dark: boolean, room: Room): void {
  const now = S.map.numbers ? metric() : null;
  if (!now) return;
  const wind = !shownLayer() && S.map.marks ? windNow() : null;
  const { w } = stage.size;
  spread(stage.bounds(10), 1 / stage.view.k, MARKS, (x, y) => {
    const v = now.at(x, y);
    if (v === null || !Number.isFinite(v) || v < now.least) return;
    const words = now.say(v);
    const half = words.length * 3.8 + 2;
    let [px, py] = stage.at(x, y);
    py += 4;
    const blow = wind?.(x, y);
    if (blow) {
      /* the number stands behind the mark, never on its feathers */
      const from = (polar(blow[0], blow[1]).from * Math.PI) / 180;
      px -= Math.sin(from) * (half + 5);
      py += 0.5 + Math.cos(from) * 13;
    }
    if (px < half + 4 || px > w - half - 4 || py < 14 || !room.claim([px - half, py - 10, px + half, py + 3])) return;
    writeNumber(c, words, px, py, dark, FONT);
  });
}

/* ---- highest and lowest in view: worked out when the map rests, so they do not flicker under a finger ---- */
let found: { key: string; high: Value[]; low: Value[] } = { key: '', high: [], low: [] };
export function drawPeaks(stage: Stage, c: CanvasRenderingContext2D, room: Room): void {
  const now = S.map.peaks ? metric() : null;
  if (!now) return;
  const { view, size } = stage;
  const [right, floor] = edges(size);
  const { height } = S.map;
  const key = [
    now.key,
    S.t,
    height.kind,
    'metres' in height ? height.metres : '',
    S.model,
    feedVersion(),
    view.x.toFixed(0),
    view.y.toFixed(0),
    view.k.toFixed(2),
    right,
    floor
  ].join();
  if (key !== found.key && !stage.busy && !S.scrub) {
    const list: Value[] = [];
    for (let py = 42; py < floor - 14; py += 13)
      for (let px = 16; px < right - 14; px += 13) {
        if (!room.open([px, py, px + 1, py + 1])) continue; /* only what can be seen */
        const [x, y] = stage.back(px, py);
        const v = now.at(x, y);
        if (v !== null) list.push({ x, y, v });
      }
    const apart = 105 / view.k;
    found = { key, high: peaks(list, true, apart, 3, now.least), low: now.lows ? peaks(list, false, apart, 2) : [] };
  }
  for (const [list, high] of [
    [found.high, true],
    [found.low, false]
  ] as const)
    for (const { x, y, v } of list) {
      const at = stage.at(x, y);
      const words = now.say(v);
      const wide = words.length * 8.2 + 25;
      if (at[0] < 0 || at[0] > right || at[1] < 0 || at[1] > floor) continue;
      /* over its point, under it, or beside it, wherever nothing is in the way */
      const spots: readonly (readonly [number, number])[] = [
        [at[0] - wide / 2, at[1] - 32],
        [at[0] - wide / 2, at[1] + 10],
        [at[0] + 9, at[1] - 11.5],
        [at[0] - wide - 9, at[1] - 11.5]
      ];
      const box = spots
        .map(([a, b]): Rect => {
          const left = Math.max(4, Math.min(right - wide - 4, a));
          return [left - 2, b - 2, left + wide + 2, b + 25];
        })
        .find(rect => rect[1] > 6 && rect[3] < floor && room.free(rect));
      if (!box) continue;
      room.take(box);
      writePeak(c, words, at, [box[0] + 2, box[1] + 2], wide, high, FONT);
    }
}
