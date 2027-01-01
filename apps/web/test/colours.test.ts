/** The coloured layer while the map moves: only new places are read. */
import { expect, it } from 'vitest';
import { mapReading } from '@av/feed';
import { perObject } from '@av/air/cache';
import { S } from '@av/state';
import { changed, feed, open, settle, use } from './app.ts';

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
