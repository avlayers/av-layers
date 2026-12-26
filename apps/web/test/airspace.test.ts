// @vitest-environment happy-dom
/** Airspace on every screen: limits above the ground, holes, two zones with the same name, and missing data. */
import { afterEach, describe, expect, it } from 'vitest';
import { blank, LOADING, ready, unserved, type Airspace, type Feed } from '@av/feed';
import type { Pos } from '@av/pilot';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { airspaceAt } from '../src/core/airspace.ts';
import { assess } from '../src/core/assessment.ts';
import { dayBars } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { changed, NOON, openPhone, quietly, withHours } from './phone.ts';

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
/** The verdict of the head, with `?` if it is incomplete. */
const head = (): { readonly tone: string | undefined; readonly isSoft: boolean } => {
  const { tone, soft } = root.querySelector<HTMLElement>('.head')!.dataset;
  return { tone, isSoft: soft !== undefined };
};
const PLANS = {
  launch: ['open:elfer'],
  glide: ['open:elfer', 'glide'],
  route: ['route', 'route-load:stubai']
};

describe('while airspace is loading', () => {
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
  it('a loaded zone counts, whatever else is missing', () => {
    airspaceIs(() => ready([zone({ kind: 'nogo' })], blank('failed')));
    expect(assess(elfer, NOON).call.verdict).toBe('no');
    airspaceIs(() => ready([], blank('failed')));
    expect([airspaceAt(elfer), assess(elfer, NOON).call.soft]).toEqual([undefined, true]);
  });
  it('the meteogram has an empty row and the section is loading', async () => {
    const box = (): Element | null => root.querySelector('[data-section=meteogram] [id^=air-blank]');
    await phone.walk(['open:elfer', 'page:meteogram']);
    expect(box()).toBeNull();
    airspaceIs(() => blank('failed'));
    expect(await phone.walk(['open:elfer', 'page:meteogram'])).toEqual([]);
    expect(box()).not.toBeNull();
    await phone.walk(['open:elfer', 'zone:']);
    expect(dayBars('main', 0).state).toBe('blank');
    expect(root.querySelector('.nothing')).not.toBeNull();
  });
});

describe('limits', () => {
  it('refer to the ground if they are published that way', () => {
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
  it('start at the ground in the pictures, also below the launch', async () => {
    const drawn = async (floor: Airspace['floor']) => {
      airspaceIs(() => ready([zone({ floor, ceiling: { metres: 3000, overGround: false } })]));
      await phone.walk([]);
      /* the page opens without an animation */
      S.still = true;
      await phone.go('open:elfer', 'page:windgram');
      const chip = root.querySelector('.pane-page .zone-chip')!;
      const area = root.querySelector('.pane-page .airspace-area')!;
      const [top, high] = ['y', 'height'].map(name => Number(area.getAttribute(name)));
      return { text: chip.textContent, label: chip.getAttribute('data-hold'), foot: top! + high! };
    };
    const [ground, sea] = [await drawn(fromGround(0)), await drawn({ metres: 0, overGround: false })];
    const said = { text: 'D to 3,000', label: 'Stubai, GND–3,000 m MSL' };
    expect([ground, sea]).toMatchObject([said, said]);
    const above = await drawn(fromGround(400));
    expect(above).toMatchObject({ text: 'D 2,190' });
    expect([ground, sea].map(({ foot }) => foot > above.foot + 40)).toEqual([true, true]);
  });
  it('end at a hole', () => {
    airspaceIs(() => ready([zone({ rings: [squareOver(elfer.at, 60), squareOver(elfer.at, 20)] })]));
    expect([airspaceAt(elfer), assess(elfer, NOON).call.soft]).toEqual([null, false]);
  });
  it('follow the ground in the section, or are level if they refer to the sea', async () => {
    const corners = async (ceiling: Airspace['ceiling']): Promise<number> => {
      airspaceIs(() => ready([zone({ ceiling })]));
      await phone.walk(['open:elfer', 'zone:one']);
      return root.querySelector('[data-act="zone-pick:one"]')!.getAttribute('d')!.split('L').length;
    };
    const level = await corners({ metres: 3000, overGround: false });
    expect(await corners(fromGround(600))).toBeGreaterThan(level);
  });
});

it('is a care if the lift ends less than 100 m below a zone', async () => {
  const below = async (metres: number): Promise<string | undefined> => {
    const lift = { top: 2600 - metres, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
    const floor = { metres: 2600, overGround: false };
    connect(
      changed(
        withHours(feed, () => noon({ lift })),
        { airspace: () => ready([zone({ floor })]) }
      )
    );
    await phone.walk(['open:elfer', 'zone:one']);
    return head().tone;
  };
  expect([await below(150), await below(50), await below(-50)]).toEqual(['ok', 'care', 'care']);
});
it('counts a zone at the ground of the place while another one is open', async () => {
  const lift = { top: 1900, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
  const calm = withHours(feed, () => noon({ lift }));
  const high = zone({ floor: { metres: 3000, overGround: false } });
  const tone = async (...zones: readonly Airspace[]): Promise<string | undefined> => {
    connect(changed(calm, { airspace: () => ready(zones) }));
    await phone.walk(['open:elfer', 'zone:one']);
    return head().tone;
  };
  const ground = (kind: Airspace['kind']): Airspace => zone({ id: 'two', kind });
  expect([await tone(high), await tone(high, ground('ctl')), await tone(high, ground('nogo'))]).toEqual([
    'ok',
    'care',
    'no'
  ]);
});
it('distinguishes two zones with the same name', async () => {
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
it('reports an unknown result for a zone if the lift is unknown', async () => {
  airspaceIs(() => ready([zone({ floor: fromGround(900) })]));
  await phone.walk(['open:elfer', 'zone:one']);
  expect(['ok', 'care']).toContain(head().tone);
  connect(changed(feed, { airspace: () => ready([zone({ floor: fromGround(900) })]), week: () => blank('failed') }));
  await phone.walk(['open:elfer', 'zone:one']);
  expect(head().tone).toBe('unknown');
});
it('the section opens the zone over the place, before a lower one beside it', async () => {
  const [x, y] = elfer.at;
  const beside = zone({ id: 'beside', name: 'Beside', rings: [squareOver([x + 40, y], 20)] });
  const over = zone({ id: 'over', name: 'Over', floor: { metres: 2900, overGround: false } });
  airspaceIs(() => ready([beside, over]));
  await phone.walk(['open:elfer', 'zone:']);
  expect(root.querySelector('.zone-row h2')?.textContent).toBe('Over');
});
