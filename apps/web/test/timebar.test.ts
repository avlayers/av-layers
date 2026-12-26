// @vitest-environment happy-dom
/** What the time bar says about an hour and about a day. */
import { beforeEach, expect, it } from 'vitest';
import { ready } from '@av/feed';
import { dayVerdictText, NO_BAR, type Bar, type Bars } from '../src/core/bar.ts';
import { provideBars } from '../src/core/bars.ts';
import { dayHours } from '../src/core/time.ts';
import { Rail } from '../src/timebar/rail.ts';
import { openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
let bars: Bars;
let rail: Rail;
beforeEach(async () => {
  await phone.walk(['open:elfer']);
  provideBars('launch', { bars: () => ready(bars) });
  rail = new Rail('main');
});
const dayOf = (bar: (hour: number) => Partial<Bar>): Bars =>
  dayHours().map(hour => ({ ...NO_BAR, verdict: 'ok', name: '', ...bar(hour) }));
/** Shows a day and returns its bubble: the words, and whether its mark is dashed. */
function bubble(hours: Bars): readonly [words: string, isSoft: boolean] {
  bars = hours;
  rail.update(390);
  rail.sayDay();
  const { words, mark } = rail.bubble!;
  return [words, mark.includes('data-soft')];
}

it('a day is incomplete if one of its flyable hours is, in the bubble and for a screen reader', () => {
  const lacking = { soft: true, name: 'No gust data' };
  const day = (incomplete: number): Bars =>
    dayOf(hour => ({ verdict: hour >= 10 && hour <= 13 ? 'ok' : 'no', ...(hour === incomplete && lacking) }));
  expect([bubble(day(12)), dayVerdictText(bars)]).toEqual([
    [expect.stringMatching(/ 10–13$/), true],
    'In limits 10–13: No gust data'
  ]);
  /* the hour of 16 is not flyable, so its data do not count */
  expect([bubble(day(16)), dayVerdictText(bars)]).toEqual([
    [expect.stringMatching(/ 10–13$/), false],
    'In limits 10–13'
  ]);
});
it('has the new reason of an hour, also if its icon stays the same', () => {
  const day = (name: string): Bars => dayOf(() => ({ verdict: 'care', sign: 'sock', name }));
  bubble(day('Gusts over limit'));
  bubble(day('Wind over limit'));
  expect(rail.bar.name).toBe('Wind over limit');
});
