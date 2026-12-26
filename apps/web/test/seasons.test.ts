// @vitest-environment happy-dom
/** The hours of a day follow the light: long days in June, short ones in December. */
import { describe, expect, it } from 'vitest';
import { connect } from '../src/core/feed.ts';
import { readLink } from '../src/core/link/index.ts';
import { frame } from '../src/core/size.ts';
import { S } from '../src/core/state.ts';
import { dayHours, firstHour, lastHour } from '../src/core/time.ts';
import { follow } from '../src/places/follow.ts';
import { openPhone, quietly, sampleFeed } from './phone.ts';
import { SCREENS } from './screens.ts';

quietly();
const phone = await openPhone();
const { root } = phone;
const JUNE = Date.UTC(2026, 5, 19, 8);
const DECEMBER = Date.UTC(2026, 11, 18, 9);
const { w, h } = frame;
/** Screens with a drawing of the hours. */
const NAMES = [
  'windgram',
  'meteogram',
  'models',
  'runs',
  'week',
  'saved launches',
  'glide',
  'group',
  'zone',
  'share',
  'briefing'
];
const numbers = (): (string | null)[] =>
  [...root.querySelectorAll('.day:first-child .hour-number')].map(({ textContent }) => textContent);

describe.each([
  { name: 'June', now: JUNE, ends: [5, 22] },
  { name: 'December', now: DECEMBER, ends: [7, 17] }
])('$name', ({ now, ends }) => {
  it('has the hours with light in every drawing', async () => {
    connect(sampleFeed({ now }));
    for (const name of NAMES) expect(await phone.walk(SCREENS[name]!), name).toEqual([]);
    expect([firstHour(), lastHour()]).toEqual(ends);
    await phone.walk(['open:elfer']);
    expect(numbers()).toEqual(dayHours().map(String));
  });
  it('has them on a wide screen', async () => {
    connect(sampleFeed({ now }));
    Object.assign(frame, { w: 1280, h: 800 });
    expect(await phone.walk(['open:elfer'])).toEqual([]);
    Object.assign(frame, { w, h });
    await phone.settle();
  });
});
it('opens a link to a late hour in June', async () => {
  await phone.walk([]);
  connect(sampleFeed({ now: JUNE }));
  follow(readLink('?site=47.09860,11.32430&t=2026-06-19T19:00Z'));
  await phone.settle();
  expect(S.t).toBe(21);
});
it('moves a late hour to the last one of a short day', async () => {
  connect(sampleFeed({ now: JUNE }));
  await phone.walk([]);
  S.t = 24 + 21;
  await phone.settle();
  connect(sampleFeed({ now: DECEMBER }));
  await phone.settle();
  expect(S.t % 24).toBeLessThanOrEqual(17);
  expect(root.querySelector('.hours')?.getAttribute('aria-valuemax')).toBe('17');
});
