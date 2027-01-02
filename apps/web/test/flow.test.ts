/** Moving and still wind trails during zooms and pans. */
import { expect, it, vi } from 'vitest';
import { LOADING, ready, type Feed } from '@av/feed';
import { Flow } from '@av/map';
import { clockNow, endScrub, invalidate, S, scrubTo, startScrub } from '@av/state/testing';
import { mapStage } from '../src/map/stage.ts';
import { changed, FROM, NOON, open, pass, settle, use } from './app.ts';
import { inkOn } from './pens.ts';

type Box = readonly [number, number, number, number];
type Pt = readonly [number, number];

const inWind = (east: number, north: number): Feed =>
  changed({ wind: () => ready({ at: () => [east, north], from: FROM }) });

const inBox = ([x, y]: Pt, [bx, by, bw, bh]: Box): boolean => x >= bx && x <= bx + bw && y >= by && y <= by + bh;

it.each([false, true])('restores the sheet emptied when the land arrives (still: %s)', async still => {
  use(inWind(5, 0));
  await open();
  S.hasNoMotion = still;
  Object.assign(S.map, { wind: true, flow: true, marks: false, launches: false });
  await settle();

  const stage = mapStage()!;
  const canvas = stage.sheet('flow').canvas;
  expect(canvas.hidden).toBe(false);
  stage.clear('flow');
  stage.draw();
  expect(canvas.hidden).toBe(false);
  await pass(50);
  expect(inkOn(canvas).some(({ kind }) => kind === 'stroke')).toBe(true);
  S.map.wind = false;
  await settle();
});

it.each([false, true])('refreshes the trail grid only when the wind changes (still: %s)', async still => {
  const eastward = (east: number) => ready({ at: () => [east, 0] as const, from: FROM });
  let field = eastward(5);
  use(changed({ wind: () => field }));
  await open();
  S.hasNoMotion = still;
  Object.assign(S.map, { wind: true, flow: true, marks: false, launches: false });
  await settle();
  const set = vi.spyOn(Flow.prototype, 'setGrid');
  invalidate();
  await settle();
  expect(set).not.toHaveBeenCalled();
  field = eastward(7);
  invalidate();
  await settle();
  expect(set).toHaveBeenCalledTimes(1);
  expect(set.mock.calls[0]![0].u[0]).toBe(7);
});

it('draws the selected wind before the next animation tick and clears a missing hour', async () => {
  const east = ready({ at: () => [5, 0] as const, from: FROM });
  const west = ready({ at: () => [-5, 0] as const, from: FROM });
  const calm = ready({ at: () => [0, 0] as const, from: FROM });
  use(
    changed({
      wind(_, ms) {
        if (ms === clockNow().ms(NOON)) return east;
        if (ms === clockNow().ms(NOON + 2)) return calm;
        return ms === clockNow().ms(NOON + 1) ? west : LOADING;
      }
    })
  );
  await open();
  S.hasNoMotion = false;
  Object.assign(S.map, { wind: true, flow: true, marks: false, launches: false, height: { kind: 'top' } });
  await settle();
  const stage = mapStage()!;
  const canvas = stage.sheet('flow').canvas;
  const sign = () =>
    new Set(
      inkOn(canvas)
        .filter(({ kind }) => kind === 'stroke')
        .map(({ points }) => Math.sign(points[1]![0] - points[0]![0]))
    );
  expect(sign()).toEqual(new Set([1]));
  startScrub();
  try {
    for (const [hour, direction] of [
      [1, -1],
      [0, 1],
      [0.8, -1]
    ] as const) {
      scrubTo(0, NOON + hour);
      stage.draw();
      expect(sign()).toEqual(new Set([direction]));
    }
    scrubTo(0, NOON + 2);
    stage.draw();
    expect(sign().size).toBe(0);
    scrubTo(1, NOON);
    stage.draw();
    expect(canvas.hidden).toBe(true);
    await pass(50);
    expect(canvas.hidden).toBe(true);
  } finally {
    endScrub();
  }
});

it('shows moving trails at each new zoom without a pan', async () => {
  use(inWind(5, 0));
  await open();
  S.hasNoMotion = false;
  Object.assign(S.map, { wind: true, flow: true, marks: false, launches: false });
  await settle();

  const stage = mapStage()!;
  const c = stage.sheet('flow');
  const clear = vi.spyOn(c, 'clearRect');
  for (const factor of [2, 0.5]) {
    expect(c.canvas.hidden).toBe(false);
    clear.mockClear();
    stage.zoom(factor);
    await pass(150);
    expect(c.canvas.hidden).toBe(false);
    expect(clear).toHaveBeenCalledTimes(1);
    expect(inkOn(c.canvas).some(({ kind }) => kind === 'stroke')).toBe(true);
  }
  S.map.wind = false;
  await settle();
  expect(c.canvas.hidden).toBe(true);
});

it('keeps still trails in place while the map moves, and fills only the new strip at rest', async () => {
  const rawStill = Flow.prototype.still;
  let activeClip: readonly [Box, Box] | null = null;
  let pendingRects: Box[] = [];
  const restClips: (readonly [Box, Box])[] = [];
  let painted: Pt[] = [];
  const inStrip = (pt: Pt, [outer, inner]: readonly [Box, Box]): boolean => inBox(pt, outer) && !inBox(pt, inner);
  const still = vi.spyOn(Flow.prototype, 'still').mockImplementation(function (this: Flow, ctx) {
    rawStill.call(this, ctx);
    const last = inkOn(mapStage()!.sheet('flow').canvas).at(-1)?.points ?? [];
    if (activeClip) {
      painted = painted.filter(pt => !inStrip(pt, activeClip!));
      painted.push(...last.filter(pt => inStrip(pt, activeClip!)));
      activeClip = null;
    } else {
      painted = last.slice();
    }
  });
  let c: CanvasRenderingContext2D | null = null;
  try {
    use(inWind(5, 0));
    await open();
    Object.assign(S.map, { wind: true, marks: false, flow: true, launches: false });
    await settle();

    const stage = mapStage()!;
    c = stage.sheet('flow');
    const { w, h } = stage.size;
    const before = painted.slice();
    expect(before.length).toBeGreaterThan(50);

    Object.assign(c, {
      rect(rx: number, ry: number, rw: number, rh: number) {
        pendingRects.push([rx, ry, rw, rh]);
      },
      clip(rule?: CanvasFillRule) {
        expect(rule).toBe('evenodd');
        activeClip = [pendingRects[0]!, pendingRects[1]!];
        pendingRects = [];
        restClips.push(activeClip);
      },
      drawImage(_img: unknown, dx: number, dy: number) {
        painted = painted
          .map(([x, y]): Pt => [x + dx, y + dy])
          .filter(([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h);
      }
    });

    for (let i = 0; i < 30; i++) {
      stage.drag(1, 0);
      await pass(17);
    }
    expect(still).toHaveBeenCalledTimes(1);
    await pass(150);

    expect(still.mock.calls.length).toBeLessThanOrEqual(2);
    expect(restClips).toEqual([
      [
        [0, 0, w, h],
        [expect.closeTo(30, 5), 0, expect.closeTo(w - 30, 5), h]
      ]
    ]);
    const expected = before.map(([x, y]): Pt => [x + 30, y]).filter(([x, y]) => x >= 0 && x <= w && y >= 0 && y <= h);
    const inPlace = expected.filter(([ex, ey]) => painted.some(([px, py]) => Math.hypot(px - ex, py - ey) <= 2));
    expect(inPlace.length / expected.length).toBeGreaterThanOrEqual(0.95);

    /* a new hour or height still draws a new picture at once */
    const callsAfterRest = still.mock.calls.length;
    S.t = NOON + 1;
    await settle();
    expect(still).toHaveBeenCalledTimes(callsAfterRest + 1);
    S.map.height = { kind: 'sea', metres: 3000 };
    await settle();
    expect(still).toHaveBeenCalledTimes(callsAfterRest + 2);
  } finally {
    if (c) Object.assign(c, { rect: undefined, clip: undefined, drawImage: undefined });
    still.mockRestore();
  }
});

it('moves the trails again after they stopped', async () => {
  use(inWind(5, 0));
  await open();
  S.hasNoMotion = false;
  Object.assign(S.map, { wind: true, flow: true, marks: false, launches: false });
  await settle();
  const step = vi.spyOn(Flow.prototype, 'step');
  const moves = async (): Promise<boolean> => {
    step.mockClear();
    await pass(100);
    return step.mock.calls.length > 0;
  };
  expect(await moves()).toBe(true);
  /* a draw between two steps stops the trails while the next step waits */
  S.map.wind = false;
  mapStage()!.draw();
  await settle();
  expect(await moves()).toBe(false);
  S.map.wind = true;
  await settle();
  expect(await moves()).toBe(true);
  S.map.wind = false;
  await settle();
});
