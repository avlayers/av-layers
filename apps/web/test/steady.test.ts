/** The values at the mouse hold still long enough to read while it moves. */
import { expect, it, vi } from 'vitest';
import { ready } from '@av/feed';
import { invalidate, S } from '@av/state/testing';
import { mapStage } from '../src/map/stage.ts';
import { STEADY_MS } from '../src/map/values.tsx';
import { changed, DESKTOP, feed, FROM, open, pass, resize, settle, textOf, use } from './app.ts';
import { pointer } from './hand.ts';

it('reads the values of a moving mouse at most every STEADY_MS, once more where it rests, and at once after a jump or at a still one', async () => {
  resize(DESKTOP);
  vi.spyOn(mapStage()!.el, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, DESKTOP.w, DESKTOP.h));
  let lift = 0;
  /* a value that changes across the map */
  use(
    changed({
      field: (id, ...how) =>
        id === 'climb'
          ? ready({ at: (x: number) => 1 + (Math.floor(x / 8) % 20) / 10 + lift, from: FROM })
          : feed.field(id, ...how)
    })
  );
  await open();
  Object.assign(S.map, { layer: 'climb', wind: false });
  await settle();
  const moveTo = async (x: number): Promise<string | undefined> => {
    pointer(mapStage()!.el, 'pointermove', x, 300, { pointerType: 'mouse', buttons: 0 });
    await pass(20);
    return textOf('.pointed > span');
  };
  const first = await moveTo(400);
  const during: (string | undefined)[] = [];
  for (let x = 420; x < 560; x += 20) during.push(await moveTo(x));
  /* the next ones within STEADY_MS of the second reading keep it: the first one shows while the map can still settle */
  expect(during.slice(1, 5).every(text => text === during[0])).toBe(true);
  expect(new Set(during).size).toBeLessThanOrEqual(Math.ceil((during.length * 20) / STEADY_MS) + 1);
  /* where it rests, the values of that place, also when the wake comes before the reading is due by the clock */
  const now = performance.now.bind(performance);
  const early = vi.spyOn(performance, 'now').mockImplementation(() => now() - 150);
  await pass(STEADY_MS);
  early.mockRestore();
  const rest = textOf('.pointed > span');
  expect(rest).not.toBe(first);
  pointer(mapStage()!.el, 'pointerleave', 540, 300, { pointerType: 'mouse', buttons: 0 });
  await settle();
  expect(await moveTo(540)).toBe(rest);
  await pass(STEADY_MS);
  /* a jump reads at once: a point that moves far in one frame is somewhere else */
  const before = await moveTo(560);
  expect(await moveTo(900)).not.toBe(before);
  /* a still mouse follows new data at once */
  lift = 1;
  invalidate();
  await settle();
  expect(textOf('.pointed > span')).not.toBe(rest);
});
