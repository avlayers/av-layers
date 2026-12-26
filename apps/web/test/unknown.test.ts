// @vitest-environment happy-dom
/** Missing hours and winds of a forecast are not shown as calm, dry or in limits. */
import { afterEach, describe, expect, it } from 'vitest';
import { LOADING, ready, valueOf, type Feed } from '@av/feed';
import { kmh, type Spot } from '@av/pilot';
import type { Hour } from '@av/sky';
import { noon, QUIET, slope } from '../../../packages/pilot/test/noon.ts';
import { dayVerdictText, type Bar } from '../src/core/bar.ts';
import { launchBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { regionBars } from '../src/core/region.ts';
import { S } from '../src/core/state.ts';
import { dayHours } from '../src/core/time.ts';
import { meteogram } from '../src/launch/meteogram/index.ts';
import { throughTheDay } from '../src/launch/through.ts';
import { momentOf, windBetween } from '../src/paint/moment.ts';
import { launchShot } from '../src/share/shot/index.ts';
import { changed, DRY, NOON, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
async function openElfer(): Promise<Spot> {
  await phone.walk(['open:elfer']);
  return S.site!;
}
afterEach(() => {
  connect(feed);
});
type HourOf = Parameters<typeof withHours>[1];
const WINDLESS = { u: null, v: null, gust: null } as const;
/** No wind below a height. */
const windlessBelow =
  (z: number): HourOf =>
  hour =>
    hour && {
      ...{ ...hour, ...WINDLESS },
      levels: hour.levels.map(level => (level.z < z ? { ...level, u: null, v: null } : level))
    };
const endsAt =
  (last: number): HourOf =>
  (hour, { t }) =>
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
  it('has no climb rate and no wind for legs without data', async () => {
    connect(withHours(feed, endsAt(10)));
    await phone.walk(['route', 'route-load:stubai', 'route-page:legs']);
    const last = [...root.querySelectorAll('.leg')].at(-1)!;
    expect(last.getAttribute('aria-label')).toMatch(/wind not known, climbs not known/);
  });
});

it('a glide without wind data is unknown, from any start', async () => {
  const goal = 'glide-to:195912,129480';
  const head = (): string | undefined => root.querySelector<HTMLElement>('.head')!.dataset['tone'];
  const PLANS = [
    ['open:elfer', 'glide', goal],
    ['open:elfer', 'glide', 'glide-route', 'route-pick:0', 'route-glide', goal]
  ];
  await phone.walk(['open:elfer']);
  const nearGround = S.site!.alt - 200;
  for (const acts of PLANS) {
    await phone.walk(acts);
    expect([S.pane, head()]).toEqual(['glide', 'ok']);
  }
  for (const z of [nearGround, Infinity]) {
    connect(withHours(feed, windlessBelow(z)));
    for (const acts of PLANS) {
      await phone.walk(acts);
      expect(head(), `${S.glide.from.kind}, no wind below ${z} m`).toBe('unknown');
    }
  }
});

/** The same dry week with some values changed, from an hour of the day on. */
const dryBut = (more: Partial<Hour>, from = 0) =>
  connect(withHours(feed, (hour, { t }) => hour && { ...hour, ...DRY, ...(t % 24 >= from ? more : {}) }));

describe('the page for the driver', () => {
  const note = async (more: Partial<Hour>, from = 0): Promise<string | undefined> => {
    dryBut(more, from);
    await phone.walk(['open:elfer', 'show:pickup']);
    return root.querySelector('p.pickup-note')?.textContent;
  };
  it('reports a dry day only if every hour was checked', async () => {
    expect(await note({})).toBe('No rain or storms');
    for (const more of [{ storm: null, risks: null }, { rain: null }, { rough: true }] as const)
      expect(await note(more), JSON.stringify(more)).toBeUndefined();
  });
  it('reports showers and storms nearby like the launch, from the start of the first wet hour', async () => {
    expect(await note({ risks: { ...QUIET, showers: 2 } }, 17)).toBe('Dry until 16:00');
    expect(await note({ rain: 0.25 }, 13)).toBe('Light rain from 12:00, early or other landing possible');
    expect(await note({ risks: { ...QUIET, storm: 2 } }, 13)).toMatch(/^Thunderstorms nearby from 12:00/);
    expect(await note({ storm: 1 }, 14)).toMatch(/^Thunderstorm from 13:00/);
    /* it began hours ago, or before the first hour */
    expect(await note({ rain: 0.25 }, 8)).toBe('Light rain from 07:00, early or other landing possible');
    expect(await note({ rain: 0.25 })).toBe('Light rain, early or other landing possible');
  });
  it('reports the thunderstorm rather than the storms that may develop before it', async () => {
    const risksAt = (t: number) => ({ ...QUIET, grows: t >= 11, storm: t >= 13 ? 2 : 0 }) as const;
    connect(withHours(feed, (hour, { t }) => hour && { ...hour, ...DRY, risks: risksAt(t) }));
    await phone.walk(['open:elfer', 'show:pickup']);
    expect(root.querySelector('p.pickup-note')!.textContent).toBe(
      'Thunderstorms nearby from 12:00, early or other landing possible'
    );
  });
});

describe('texts for hours that were not checked in full', () => {
  /** The text of a day, and the verdict in the message with a shared picture. */
  const said = async (more: Partial<Hour>): Promise<readonly [string, string | undefined]> => {
    dryBut(more);
    await phone.walk(['open:elfer']);
    const [, message] = /13:00: ([^.]*)\./.exec(launchShot(S.site!, S.t).text) ?? [];
    return [dayVerdictText(launchBars(S.site!, 0)), message];
  };
  it('name what is missing', async () => {
    const [day, message] = await said({});
    /* the valley wind is too strong in the afternoon */
    expect([day, message]).toEqual(['In limits 8–14, 18–19', 'In limits']);
    expect(await said({ rough: true })).toEqual([`${day}: Outlook`, 'In limits, Outlook']);
    expect(await said({ storm: null, risks: null })).toEqual([
      `${day}: No thunderstorm data`,
      'In limits, No thunderstorm data'
    ]);
  });
});

it('the launches on the map are awaited, not added, while they load', async () => {
  const shows = (query: string): boolean => root.querySelector(`.board-list ${query}`) !== null;
  for (const [launches, isEmpty] of [
    [LOADING, false],
    [ready([]), true]
  ] as const) {
    connect(Object.assign(Object.create(feed) as Feed, { launches: () => launches }));
    await phone.walk(['list:view', 'board']);
    expect([shows('.loading'), shows('.board-none')]).toEqual([!isEmpty, isEmpty]);
  }
});
describe('the region in view', () => {
  /** The bar at noon if a share of the launches has one hour and the others another. */
  const barWith = (share: number, some: Partial<Hour>, others: Partial<Hour>): Bar => {
    const weeks = Array.from({ length: 10 }, (_, i) => {
      const hour = noon(i < share * 10 ? some : others);
      return { spot: slope({ id: String(i) }), week: { at: () => hour, run: () => null } };
    });
    connect(changed(feed, { launchWeeks: () => ready(weeks) }));
    return valueOf(regionBars(0))![dayHours().indexOf(NOON)]!;
  };
  const STORM: Partial<Hour> = { storm: 2, risks: { ...QUIET, storm: 2 } };
  it('is flyable if two launches in ten are', async () => {
    await phone.walk([]);
    const windy = { gust: kmh(35) };
    const verdicts = [0.2, 0.1].map(share => [barWith(share, {}, STORM), barWith(share, windy, STORM)]);
    expect(verdicts.map(both => both.map(({ verdict }) => verdict))).toEqual([
      ['ok', 'care'],
      ['no', 'no']
    ]);
  });
  it('has a storm from four launches in ten', async () => {
    await phone.walk([]);
    expect([barWith(0.4, STORM, {}).sky, barWith(0.3, STORM, {}).sky]).toEqual([3, 0]);
  });
});
it('a region is incomplete if every flyable launch is, also with others out of limits', async () => {
  await phone.walk([]);
  const flyable = valueOf(regionBars(6))!.filter(({ verdict }) => verdict === 'ok' || verdict === 'care');
  expect(flyable.length).toBeGreaterThan(5);
  expect(flyable.every(({ soft }) => soft)).toBe(true);
});

it('the checks mark the hours without data', async () => {
  /** Hatched hours of the first three rows. */
  const dotted = async (more: Partial<Hour> | null): Promise<readonly number[]> => {
    connect(
      withHours(feed, (hour, { t }) =>
        (t % 24 < 15 || more) && hour ? { ...hour, ...DRY, ...(t % 24 < 15 ? {} : more) } : null
      )
    );
    await phone.walk(['open:elfer']);
    const rows = meteogram(S.site!, 358).split('class="row-line"');
    return rows.map(row => row.split('class="unknown-hours"').length - 1).slice(0, 3);
  };
  expect(await dotted({})).toEqual([0, 0, 0]);
  const later = dayHours().filter(hour => hour >= 15).length;
  expect(await dotted({ rain: null })).toEqual([0, 0, later]);
  expect(await dotted(null)).toEqual([later, later, later]);
});
it('the minutes next to a missing hour have the values of the nearest hour, known or not', async () => {
  const { alt } = await openElfer();
  connect(withHours(feed, (hour, { t }) => (t % 24 === 14 ? null : hour && { ...hour, ...DRY, gust: 5 })));
  const at = (t: number): readonly boolean[] => {
    const { wind, gust } = momentOf(S.site!, t);
    return [wind !== null, gust !== null, windBetween(S.site!, alt + 500, t) !== null];
  };
  expect([13.4, 13.6, 14, 14.4, 14.6].map(at)).toEqual(
    [true, false, false, false, true].map(isKnown => Array(3).fill(isKnown))
  );
});
it('the temperature at launch is not that of a valley far below it', async () => {
  const { alt } = await openElfer();
  const drawn = async (ground: number): Promise<boolean> => {
    const levels = (hour: Hour): Hour['levels'] => hour.levels.map(level => ({ ...level, temp: null }));
    connect(withHours(feed, hour => hour && { ...hour, ground, temp: 24, levels: levels(hour) }));
    await phone.settle();
    return throughTheDay(S.site!, 390).includes('24°');
  };
  expect([await drawn(alt - 100), await drawn(alt - 900)]).toEqual([true, false]);
});
