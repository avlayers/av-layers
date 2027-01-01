/** The limits of the pilot: how their sliders move, and what follows them at once. */
import { describe, expect, it } from 'vitest';
import { ready, unserved, type Airspace } from '@av/feed';
import { kmh, type Limits, type Pos } from '@av/pilot';
import { KMH } from '@av/air/math';
import { S } from '@av/state/testing';
import { barNow, changed, find, go, open, settle, use } from './app.ts';
import { finger } from './hand.ts';
import { calmWeek } from './weather.ts';

const inKmh = ({ wind, gust }: Limits): readonly [wind: number, gust: number] => [
  Math.round(wind * KMH),
  Math.round(gust * KMH)
];

it('for gusts is never below the one for wind, and one takes the other along only during a drag', async () => {
  await open('show:settings');
  const row = (id: string): HTMLElement =>
    Object.defineProperty(find(`[data-slide="limit:${id}"]`), 'clientWidth', { value: 100, configurable: true });
  const drag = async (id: string, dx: number) => {
    const hand = finger(row(id))
      .down(50, 10)
      .to(50 + dx, 10);
    await settle();
    return { hand, limits: inKmh(S.limits) };
  };
  S.limits = { wind: kmh(20), gust: kmh(25) };
  await settle();
  const { hand, limits: both } = await drag('wind', 40);
  expect([both[0] > 25, both[1]]).toEqual([true, both[0]]);
  hand.to(50, 10).up();
  await settle();
  expect(inKmh(S.limits)).toEqual([20, 25]);
  const held = await drag('gust', -40);
  /* a slider held down keeps its edit, and the link with it, from later files */
  held.hand.up();
  await settle();
  const [wind, gust] = held.limits;
  expect([gust < 20, wind]).toEqual([true, gust]);
});

describe('the hours of an open airspace', () => {
  /** A square around Elfer from a height above the sea. */
  const zoneFrom = (id: string, metres: number, [x, y]: Pos): Airspace => ({
    ...{ id, name: id, kind: 'ctl', cls: 'D', hours: unserved('airspace-hours') },
    ...{ floor: { metres, overGround: false }, ceiling: { metres: 9000, overGround: false } },
    rings: [
      [
        [x - 60, y - 60],
        [x + 60, y - 60],
        [x + 60, y + 60],
        [x - 60, y + 60]
      ]
    ]
  });
  it('follow the zone that is selected, and the limits', async () => {
    await open('open:elfer');
    const { at } = S.site!;
    const lift = { top: 3000, climb: 2, base: null, cloudTop: null, clouds: 'none' } as const;
    const zones = ['low', 'high'].map((id, i) => zoneFrom(id, 2500 + 1500 * i, at));
    use(changed({ airspace: () => ready(zones) }, calmWeek({ speed: 18, lift })));
    await go('zone:high');
    expect(barNow().verdict).toBe('ok');
    await go('zone-next:1');
    expect([S.zone!.id, barNow().verdict]).toEqual(['low', 'care']);
    S.limits = { wind: kmh(10), gust: kmh(15) };
    await settle();
    expect(barNow().verdict).toBe('no');
  });
});
