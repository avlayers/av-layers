// @vitest-environment happy-dom
/** Airspace on every screen that judges by it: limits that count from the ground, holes, two zones with one name, and none that is known. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, ready, unserved, type Airspace, type Feed } from '@av/feed';
import type { Pos } from '@av/pilot';
import { airspaceAt } from '../src/core/airspace.ts';
import { assess } from '../src/core/assessment.ts';
import { dayBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { changed, NOON, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
afterEach(() => {
  connect(feed);
});
const airspaceIs = (airspace: Feed['airspace']): void => connect(changed(feed, { airspace }));
await phone.walk(['open:elfer']);
const elfer = S.site!;
const squareOver = ([x, y]: Pos, half: number): readonly Pos[] => [
  [x - half, y - half],
  [x + half, y - half],
  [x + half, y + half],
  [x - half, y + half]
];
const fromGround = (metres: number) => ({ metres, overGround: true });
const zone = (own: Partial<Airspace> = {}): Airspace => ({
  id: 'one',
  name: 'Stubai',
  kind: 'ctl',
  cls: 'D',
  floor: fromGround(0),
  ceiling: { metres: Infinity, overGround: false },
  rings: [squareOver(elfer.at, 60)],
  hours: unserved('airspace-hours'),
  ...own
});
/** The colour of the head, and whether its edge is dashed. */
const head = (): { readonly tone: string | undefined; readonly isSoft: boolean } => {
  const { tone, soft } = root.querySelector<HTMLElement>('.head')!.dataset;
  return { tone, isSoft: soft !== undefined };
};
const PLANS = {
  launch: ['open:elfer'],
  glide: ['open:elfer', 'glide', 'glide-wind'],
  route: ['route', 'route-load:stubai']
};

describe('while nobody knows the airspace', () => {
  it.each(Object.entries(PLANS))('%s says that something was not checked', async (_name, acts) => {
    expect(await phone.walk(acts)).toEqual([]);
    const { tone, isSoft } = head();
    expect(isSoft).toBe(false);
    for (const answer of [LOADING, blank('failed'), ready([], blank('failed'))]) {
      airspaceIs(() => answer);
      await phone.walk(acts);
      expect(head()).toEqual({ tone, isSoft: true });
    }
  });
  it('a zone that is here forbids, whatever else is still missing', () => {
    airspaceIs(() => ready([zone({ kind: 'nogo' })], blank('failed')));
    expect(assess(elfer, NOON).call.verdict).toBe('no');
    airspaceIs(() => ready([], blank('failed')));
    expect([airspaceAt(elfer), assess(elfer, NOON).call.soft]).toEqual([undefined, true]);
  });
  it('the checks have an empty box for it, and the cut waits', async () => {
    const box = (): Element | null => root.querySelector('[data-section=why] [id^=air-blank]');
    await phone.walk(['open:elfer', 'page:why']);
    expect(box()).toBeNull();
    airspaceIs(() => blank('failed'));
    expect(await phone.walk(['open:elfer', 'page:why'])).toEqual([]);
    expect(box()).not.toBeNull();
    await phone.walk(['open:elfer', 'zone:']);
    expect(dayBars('main', 0).state).toBe('blank');
    expect(root.querySelector('.nothing')).not.toBeNull();
  });
});

describe('limits', () => {
  it('count from the ground under them where they are published that way', () => {
    const shut = (own: Partial<Airspace>): string | undefined => {
      airspaceIs(() => ready([zone(own)]));
      return airspaceAt(elfer)?.name;
    };
    expect(shut({})).toBe('Stubai');
    expect(shut({ floor: fromGround(300) })).toBeUndefined();
    expect(shut({ ceiling: fromGround(300) })).toBe('Stubai');
    expect(shut({ ceiling: { metres: elfer.alt - 100, overGround: false } })).toBeUndefined();
    expect(shut({ kind: 'notice' })).toBeUndefined();
  });
  it('end at a hole', () => {
    airspaceIs(() => ready([zone({ rings: [squareOver(elfer.at, 60), squareOver(elfer.at, 20)] })]));
    expect([airspaceAt(elfer), assess(elfer, NOON).call.soft]).toEqual([null, false]);
  });
  it('go up and down with the ground in the cut, and are level where they count from the sea', async () => {
    const corners = async (ceiling: Airspace['ceiling']): Promise<number> => {
      airspaceIs(() => ready([zone({ ceiling })]));
      await phone.walk(['open:elfer', 'zone:one']);
      return root.querySelector('[data-act="zone-pick:one"]')!.getAttribute('d')!.split('L').length;
    };
    const level = await corners({ metres: 3000, overGround: false });
    expect(await corners(fromGround(600))).toBeGreaterThan(level);
  });
});

it('tells two zones with one name apart', async () => {
  airspaceIs(() => ready([zone(), zone({ id: 'two', cls: 'E', floor: fromGround(900) })]));
  await phone.walk(['open:elfer', 'zone:two']);
  const open = (): string | null | undefined => root.querySelector('.zone-class')?.textContent;
  const seen = [open()];
  for (const _ of [1, 2]) {
    await phone.go('zone-next:1');
    seen.push(open());
  }
  expect(seen).toEqual(['E', 'D', 'E']);
});
it('says that nobody knows whether the lift reaches a zone, when nobody knows the lift', async () => {
  airspaceIs(() => ready([zone({ floor: fromGround(900) })]));
  await phone.walk(['open:elfer', 'zone:one']);
  expect(['ok', 'care']).toContain(head().tone);
  connect(changed(feed, { airspace: () => ready([zone({ floor: fromGround(900) })]), week: () => blank('failed') }));
  await phone.walk(['open:elfer', 'zone:one']);
  expect(head().tone).toBe('unknown');
});
