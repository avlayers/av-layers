// @vitest-environment happy-dom
/** The hours of the map from the hours of its launches. */
import { expect, it } from 'vitest';
import { blank, ready, valueOf, type LaunchWeek } from '@av/feed';
import type { Hour } from '@av/sky';
import type { Bar } from '../src/core/bar.ts';
import { dayBars, viewBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { hourAt } from '../src/core/forecast.ts';
import { S } from '../src/core/state.ts';
import { firstHour } from '../src/core/time.ts';
import { changed, DRY, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed } = phone;
await phone.walk(['open:elfer']);
const calm: Hour = { ...hourAt(S.site!, NOON)!, ...DRY, u: 0, v: 0, gust: 1 };
const KINDS = {
  ok: calm,
  unsure: { ...calm, rough: true },
  care: { ...calm, rain: 0.25 },
  no: { ...calm, storm: 2 },
  none: null
} as const satisfies Record<string, Hour | null>;
type Kind = keyof typeof KINDS;
/** The bar of noon for launches like these. */
function barOf(...kinds: readonly Kind[]): Bar {
  const spot = S.site!;
  const weeks = kinds.map((kind): LaunchWeek => {
    const at = KINDS[kind];
    return { spot, week: { at: () => at, run: () => null } };
  });
  connect(changed(feed, { launchWeeks: () => ready(weeks) }));
  return valueOf(viewBars(0))![NOON - firstHour()]!;
}
const many = (kind: Kind, count: number): Kind[] => Array.from({ length: count }, () => kind);

it('is flyable from the same share of green and of amber launches', () => {
  const verdicts = (['ok', 'care'] as const).map(kind =>
    [1, 2].map(count => barOf(...many(kind, count), ...many('no', 10)).verdict)
  );
  expect(verdicts).toEqual([
    ['no', 'ok'],
    ['no', 'care']
  ]);
});
it('is unsure if none of the launches that make it flyable is sure', () => {
  expect(barOf('unsure', 'unsure', 'care')).toMatchObject({ verdict: 'ok', soft: true });
  expect(barOf('unsure', 'ok', 'care')).toMatchObject({ verdict: 'ok', soft: false });
});
it('is unsure if the launches without a forecast could change it', () => {
  expect(barOf('ok', ...many('none', 14))).toMatchObject({ verdict: 'ok', soft: true });
  expect(barOf(...many('ok', 3), ...many('none', 14))).toMatchObject({ verdict: 'ok', soft: false });
  expect(barOf(...many('no', 3), ...many('none', 14))).toMatchObject({ verdict: 'no', soft: false });
});
it('a place without a forecast has blank hours', async () => {
  connect(changed(feed, { week: () => blank('outside') }));
  await phone.walk(['open:elfer']);
  expect(dayBars('main', 0).state).toBe('blank');
});
