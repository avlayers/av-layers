// @vitest-environment happy-dom
/** Hours and winds a forecast lacks: no screen may read them as calm, dry or fine. */
import { afterEach, describe, expect, it } from 'vitest';
import { mapReading, type Feed } from '@av/feed';
import type { Hour } from '@av/sky';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
type HourOf = (hour: Hour | null | undefined, t: number) => Hour | null | undefined;
/** The same forecast with other hours, at one place and along a line. */
const withHours = (change: HourOf): Feed =>
  changed(feed, {
    week: (...asked) => mapReading(feed.week(...asked), week => ({ ...week, at: t => change(week.at(t), t) })),
    along: (...asked) =>
      mapReading(feed.along(...asked), ({ near }) => ({
        near(at) {
          const week = near(at);
          return week && { ...week, at: t => change(week.at(t), t) };
        }
      }))
  });
const WINDLESS = { u: null, v: null, gust: null } as const;
const windless: HourOf = hour =>
  hour && { ...hour, ...WINDLESS, levels: hour.levels.map(level => ({ ...level, u: null, v: null })) };
const endsAt =
  (last: number): HourOf =>
  (hour, t) =>
    t > last ? null : hour;

describe('a forecast that ends in the middle of the day', () => {
  it('has dots under the hours nobody knows on the page of the group', async () => {
    const dots = (): number => root.querySelectorAll('.pane-page svg [stroke-dasharray="2 5"]').length;
    await phone.walk(['route', 'route-load:stubai', 'route-page:group']);
    expect(dots()).toBe(0);
    connect(withHours(endsAt(13)));
    await phone.walk(['route', 'route-load:stubai', 'route-page:group']);
    expect(dots()).toBeGreaterThan(5);
  });
  it('leaves climb and wind of a leg open', async () => {
    connect(withHours(endsAt(10)));
    await phone.walk(['route', 'route-load:stubai', 'route-page:legs']);
    const last = [...root.querySelectorAll('.leg')].at(-1)!;
    expect(last.getAttribute('aria-label')).toMatch(/wind not known, climbs not known/);
  });
});

it('a glide in air without a wind is not known, wherever it starts', async () => {
  const goal = 'glide-to:195930,129440';
  const head = (): string | undefined => root.querySelector<HTMLElement>('.head')!.dataset['tone'];
  const PLANS = [
    ['open:elfer', 'glide', goal],
    ['open:elfer', 'glide', 'glide-route', 'route-pick:0', 'route-glide', goal]
  ];
  for (const acts of PLANS) {
    await phone.walk(acts);
    expect([S.pane, head()]).toEqual(['glide', 'ok']);
  }
  connect(withHours(windless));
  for (const acts of PLANS) {
    await phone.walk(acts);
    expect(head(), S.glide.from.kind).toBe('unknown');
  }
});
