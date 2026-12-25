// @vitest-environment happy-dom
/** Missing hours and winds of a forecast are not shown as isStill, dry or in limits. */
import { afterEach, describe, expect, it } from 'vitest';
import { valueOf } from '@av/feed';
import type { Hour } from '@av/sky';
import { sayDay } from '../src/core/bar.ts';
import { launchBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { regionBars } from '../src/core/region.ts';
import { S } from '../src/core/state.ts';
import { checksChart } from '../src/launch/checks/index.ts';
import { launchShot } from '../src/share/shot/index.ts';
import { openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
type HourOf = Parameters<typeof withHours>[1];
const WINDLESS = { u: null, v: null, gust: null } as const;
const windless: HourOf = hour =>
  hour && { ...hour, ...WINDLESS, levels: hour.levels.map(level => ({ ...level, u: null, v: null })) };
const endsAt =
  (last: number): HourOf =>
  (hour, t) =>
    t > last ? null : hour;

describe('a forecast that ends in the middle of the day', () => {
  it('marks the hours without data on the page of the group', async () => {
    const dots = (): number => root.querySelectorAll('.pane-page .unknown-hours').length;
    await phone.walk(['route', 'route-load:stubai', 'route-page:group']);
    expect(dots()).toBe(0);
    connect(withHours(feed, endsAt(13)));
    await phone.walk(['route', 'route-load:stubai', 'route-page:group']);
    expect(dots()).toBeGreaterThan(5);
  });
  it('leaves climb and wind of a leg open', async () => {
    connect(withHours(feed, endsAt(10)));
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
  connect(withHours(feed, windless));
  for (const acts of PLANS) {
    await phone.walk(acts);
    expect(head(), S.glide.from.kind).toBe('unknown');
  }
});

const QUIET = { storm: 0, grows: false, showers: false, wind: 0, lowCloud: false } as const;
const DRY = { rain: 0, storm: 0, risks: QUIET, cover: { all: 0, low: 0, mid: 0, high: 0 }, rough: false } as const;
/** The same dry week with some of its numbers changed, from an hour of the day on. */
const dryBut = (more: Partial<Hour>, from = 0) =>
  connect(withHours(feed, (hour, t) => hour && { ...hour, ...DRY, ...(t % 24 >= from ? more : {}) }));

describe('the page for the driver', () => {
  const note = async (more: Partial<Hour>, from = 0): Promise<string | undefined> => {
    dryBut(more, from);
    await phone.walk(['open:elfer', 'show:driver']);
    return root.querySelector('p.driver-note')?.textContent;
  };
  it('promises a dry day only where every hour was checked', async () => {
    expect(await note({})).toBe('Dry all day');
    for (const more of [{ storm: null, risks: null }, { rain: null }, { rough: true }] as const)
      expect(await note(more), JSON.stringify(more)).toBeUndefined();
  });
  it('tells of showers and storms close by as the launch does', async () => {
    expect(await note({ risks: { ...QUIET, showers: true } }, 17)).toBe('Dry until 17:00');
    expect(await note({ rain: 0.25 }, 13)).toBe('Showers from 13:00. The flight may end earlier and elsewhere');
    expect(await note({ risks: { ...QUIET, storm: 2 } }, 13)).toMatch(/^Storms nearby from 13:00/);
    expect(await note({ storm: 1 }, 14)).toMatch(/^Thunderstorm from 14:00/);
  });
});

describe('words about hours that were not checked', () => {
  const said = async (more: Partial<Hour>): Promise<readonly [string, string]> => {
    dryBut(more);
    await phone.walk(['open:elfer']);
    return [sayDay(launchBars(S.site!, 0)), launchShot(S.site!, S.t).text];
  };
  it('are not those about checked ones', async () => {
    const [day, picture] = await said({});
    expect([day, picture]).toEqual([
      expect.stringMatching(/^in limits \d+ to \d+$/),
      expect.stringMatching(/In limits$/)
    ]);
    expect(await said({ rough: true })).toEqual([`${day}, unsure`, `${picture}, rough forecast`]);
    expect(await said({ storm: null, risks: null })).toEqual([`${day}, unsure`, `${picture}, storms unchecked`]);
  });
});

it('a region is unsure while every flyable launch is, also with others out of limits', async () => {
  await phone.walk([]);
  const flyable = valueOf(regionBars(6))!.filter(({ verdict }) => verdict === 'ok' || verdict === 'care');
  expect(flyable.length).toBeGreaterThan(5);
  expect(flyable.every(({ soft }) => soft)).toBe(true);
});

it('the checks mark the hours without data', async () => {
  /** Marked hours of the first three rows. */
  const dotted = async (more: Partial<Hour> | null): Promise<readonly number[]> => {
    connect(
      withHours(feed, (hour, t) =>
        (t % 24 < 15 || more) && hour ? { ...hour, ...DRY, ...(t % 24 < 15 ? {} : more) } : null
      )
    );
    await phone.walk(['open:elfer']);
    const rows = checksChart(S.site!, 358).split('class="row-line"');
    return rows.map(row => row.split('class="unknown-hours"').length - 1).slice(0, 3);
  };
  expect(await dotted({})).toEqual([0, 0, 0]);
  expect(await dotted({ rain: null })).toEqual([0, 0, 6]);
  expect(await dotted(null)).toEqual([6, 6, 6]);
});
