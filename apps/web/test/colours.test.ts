/** The coloured layer during pans and scrubs. */
import { expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, type Reading } from '@av/feed';
import { perObject } from '@av/air/cache';
import { clockNow, endScrub, invalidate, S, scrubTo, startScrub } from '@av/state/testing';
import { drawnColours } from '../src/map/colours.ts';
import { valueReader, windNow } from '../src/map/fields.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, feed, FROM, NOON, open, pass, settle, use } from './app.ts';

let reads = 0;
const counted = perObject(<F extends { at: (x: number, y: number) => unknown }>(field: F): F => ({
  ...field,
  at(x: number, y: number) {
    reads++;
    return field.at(x, y);
  }
}));
const counting = changed({
  field: (...how) => mapReading(feed.field(...how), counted),
  wind: (...how) => mapReading(feed.wind(...how), counted)
});
/** Reads of the layer after a move to the east past the margin of 110 px, as a share of those of the first drawing. */
async function readsAfterMove(): Promise<number> {
  /* samples that an earlier file left can cover this view; another grid step drops them */
  S.map.k *= 4;
  await settle();
  S.map.k /= 4;
  await settle();
  const all = reads;
  reads = 0;
  S.map.x += 160 / S.map.k;
  await settle();
  return reads / all;
}

it('reads only the places that came into view when the map moves past its margin (#2089)', async () => {
  use(counting);
  await open();
  reads = 0;
  S.map.layer = 'top';
  const share = await readsAfterMove();
  expect([share > 0, share < 0.5]).toEqual([true, true]);
});

it('shows the selected hour and its wind while scrubbing until both hours can blend', async () => {
  let earlier: Reading<number> = LOADING;
  let selected = ready(6);
  const read = (ms: number) => (ms === clockNow().ms(NOON) ? earlier : selected);
  use(
    changed({
      field: (_, ms) => mapReading(read(ms), n => ({ at: () => n, from: FROM })),
      wind: (_, ms) => mapReading(read(ms), n => ({ at: () => [n, 0] as const, from: FROM }))
    })
  );
  await open();
  Object.assign(S.map, { layer: 'climb', wind: true, flow: true });
  S.still = false;
  startScrub();
  scrubTo(0, NOON + 0.8);
  await pass(500);
  const shown = async (next = ready(6)) => {
    selected = next;
    invalidate();
    await settle();
    return [
      drawnColours()?.at,
      valueReader('climb')?.(S.map.x, S.map.y),
      windNow()?.(S.map.x, S.map.y),
      mapStage()!.isBlank('flow')
    ];
  };
  const warm = [NOON + 1, 6, [6, 0], false];
  const empty = [undefined, undefined, undefined, true];
  for (const lost of [blank('failed'), ready(6, LOADING), ready(6, blank('failed'))]) {
    expect(await shown()).toEqual(warm);
    expect(await shown(lost)).toEqual(empty);
  }
  expect(await shown()).toEqual(warm);
  earlier = blank('offline');
  expect(await shown()).toEqual(empty);
  earlier = ready(1);
  expect(await shown()).toEqual([NOON + 19 / 24, 5, [5, 0], false]);
  endScrub();
  await pass(400);
  expect(await shown()).toEqual(warm);
});
