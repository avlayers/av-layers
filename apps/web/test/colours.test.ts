/** The coloured layer during pans and scrubs. */
import { expect, it, vi } from 'vitest';
import { blank, LOADING, mapReading, ready, type Reading } from '@av/feed';
import { perObject } from '@av/air/cache';
import { clockNow, endScrub, invalidate, S, scrubTo, startScrub } from '@av/state/testing';
import { drawnColours } from '../src/map/colours.ts';
import { valueReader, windNow } from '../src/map/fields.ts';
import { mapStage } from '../src/map/stage.ts';
import { changed, DESKTOP, feed, FROM, NOON, open, pass, resize, settle, use } from './app.ts';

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

it('reuses hourly wind, weather and coverage samples through a scrub and reads new places after a pan', async () => {
  resize(DESKTOP);
  use(counting);
  await open();
  Object.assign(S.map, {
    wind: true,
    height: { kind: 'top' },
    flow: true,
    marks: true,
    layer: 'climb',
    rain: true,
    cloud: true,
    launches: false
  });
  S.hasNoMotion = false;
  S.map.k *= 2;
  await settle();
  startScrub();
  const move = async (hour: number) => {
    reads = 0;
    scrubTo(0, hour);
    invalidate(); /* new data elsewhere, same fields here */
    await settle();
    return reads;
  };
  expect(await move(NOON + 1)).toBeGreaterThan(100);
  expect(await move(NOON + 0.6)).toBe(0);
  expect(await move(NOON + 0.3)).toBe(0);
  expect(await move(NOON)).toBe(0);
  endScrub();
  S.map.x += 20 / S.map.k;
  await settle();
  expect(reads).toBeGreaterThan(100);
});

it('clears cached wind, trails and speed colours on the first map redraw after expiry', async () => {
  const expiresAtMs = Date.now() + 60_000;
  const wind = ready({ at: () => [5, 0] as const, from: FROM, expiresAtMs });
  use(changed({ wind: () => wind }));
  await open();
  Object.assign(S.map, { wind: true, flow: true, marks: true, layer: 'speed', launches: false });
  await settle();
  const stage = mapStage()!;
  expect(windNow(stage)?.(S.map.x, S.map.y)).toEqual([5, 0]);
  expect([stage.isBlank('flow'), stage.isBlank('colours')]).toEqual([false, false]);
  vi.spyOn(Date, 'now').mockReturnValue(expiresAtMs);
  stage.draw();
  expect([windNow(stage), windNow(), drawnColours()]).toEqual([null, null, null]);
  expect([stage.isBlank('flow'), stage.isBlank('colours')]).toEqual([true, true]);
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
  S.hasNoMotion = false;
  startScrub();
  scrubTo(0, NOON + 0.8);
  await pass(500);
  const shown = async (next = ready(6)) => {
    selected = next;
    invalidate();
    await settle();
    expect(windNow(mapStage()!)?.(S.map.x, S.map.y)).toEqual(windNow()?.(S.map.x, S.map.y));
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
