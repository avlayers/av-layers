import { afterEach, expect, it, vi } from 'vitest';
import { endScrub, scrubTo, startScrub } from './clockwork.ts';
import { beat, drawNow, onBeat, setDraw } from './frames.ts';
import { actText, define, runBeforeDraw, update, watch } from './run.ts';
import { reset, S } from './state.ts';

afterEach(() => {
  drawNow();
  setDraw(() => {});
  reset();
});

it('publishes controller writes after an await, folding them and a pending beat into one draw', async () => {
  const draw = vi.fn();
  const move = vi.fn();
  const stop = onBeat(move);
  setDraw(draw);
  try {
    await Promise.resolve();
    beat();
    const map = S.map;
    update(map, { wind: false });
    update(S, { words: true });
    expect([map === S.map, S.map.wind, S.words]).toEqual([true, false, true]);
    drawNow();
    drawNow();
    expect(draw).toHaveBeenCalledOnce();
    expect(move).not.toHaveBeenCalled();
  } finally {
    stop();
  }
});

it('runs nested commands in order and retains colons inside a DOM argument', async () => {
  const seen: string[] = [];
  const stop = watch((name, arg) => seen.push(name + ':' + arg));
  try {
    define({
      zoom: arg => {
        update(S, { query: arg });
        actText('later:1');
      }
    });
    actText('zoom:once:again');
    expect(S.query).toBe('once:again');
    expect(seen).toEqual(['later:1', 'zoom:once:again']);
    expect(() => actText('unknown-view:1')).toThrow('Unknown command');
  } finally {
    stop();
  }
});

it('does not loop on preparation, and resumes publication after a failed preparation', () => {
  const draw = vi.fn();
  setDraw(draw);
  expect(() =>
    runBeforeDraw(() => {
      update(S, { t: 12 });
      throw new Error('broken');
    })
  ).toThrow('broken');
  drawNow();
  expect(draw).not.toHaveBeenCalled();
  update(S, { t: 13 });
  drawNow();
  expect(draw).toHaveBeenCalledOnce();
});

it.each([false, true])('flushes a same-step release and draws a new route quarter with reduced motion %s', still => {
  reset({ pane: 'route', hasNoMotion: still, t: 12 });
  const draw = vi.fn();
  const move = vi.fn();
  setDraw(draw);
  const stop = onBeat(move);
  try {
    startScrub();
    drawNow();
    expect(draw).toHaveBeenCalledOnce();
    draw.mockClear();
    scrubTo(0, 12.05);
    drawNow();
    expect(move).toHaveBeenCalledOnce();
    expect(draw).not.toHaveBeenCalled();
    scrubTo(0, 12.25);
    drawNow();
    expect([S.t, S.scrub]).toEqual([12.25, true]);
    endScrub();
    drawNow();
    expect(draw).toHaveBeenCalledTimes(2);
    expect(S.scrub).toBe(false);
  } finally {
    stop();
  }
});
