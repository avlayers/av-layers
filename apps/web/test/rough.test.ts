/** Rough arrival marking in v2 across legs, map labels, route head, pickup, and shared picture. */
import { expect, it, vi } from 'vitest';
import { ready } from '@av/feed';
import { distance, step, type Pos } from '@av/pilot';
import { render, S } from '@av/state/testing';
import { noon } from '../../../packages/pilot/test/noon.ts';
import { routeNow } from '../src/route/flight.ts';
import { routeText } from '../src/share/text/route.ts';
import { changed, go, nameOf, open, setLine, settle, textOf, textsOf, use } from './app.ts';
import { calm, calmWeek } from './weather.ts';

it('marks rough arrivals on missing wind across legs, map labels, route head, pickup, and shared picture', async () => {
  const share = vi.fn(async (_data: ShareData) => {});
  vi.stubGlobal('navigator', { share });
  await open('open:elfer');
  const start = S.site!.at;
  const mid = step(start, 90, 30_000);
  const goal = step(start, 180, 2000);
  const clearHour = calm(noon({ speed: 3 }));
  const withGap = (gapM: number) =>
    changed(
      {
        relief: () => ready({ at: () => 1200 }),
        along: () =>
          ready({
            at: (at: Pos) => (at[1] > start[1] + 10 && distance(goal, at) < gapM ? null : clearHour)
          })
      },
      calmWeek()
    );
  const inspect = async (gapM: number) => {
    share.mockClear();
    use(withGap(gapM));
    await go('route', setLine(start, mid, goal), 'route-page:legs');
    S.t = 13;
    S.route.overGround = false;
    render();
    await settle();
    const legTimes = textsOf('.leg time');
    const legNames = [...document.querySelectorAll('.leg')].map(el => el.getAttribute('aria-label')!);
    const headHidden = [...document.querySelectorAll('.head small [aria-hidden="true"]')].map(el => el.textContent);
    const headSr = [...document.querySelectorAll('.head small .sr-only')].map(el => el.textContent);
    await go(`route-at:${Math.round(routeNow()!.metres)}`);
    const valuesHidden = [...document.querySelectorAll('.values b [aria-hidden="true"]')].map(el => el.textContent);
    const valuesSr = [...document.querySelectorAll('.values b .sr-only')].map(el => el.textContent);
    S.route.along = null;
    await go('route-page:');
    S.extent = null;
    [S.map.x, S.map.y, S.map.k] = [mid[0], mid[1], 1];
    render();
    await settle();
    const tp1Label = textOf('[data-id="turn-1"] span');
    const tp1Name = nameOf('[data-id="turn-1"]');
    [S.map.x, S.map.y, S.map.k] = [goal[0], goal[1], 1];
    render();
    await settle();
    const tp2Label = textOf('[data-id="turn-2"] span');
    const tp2Name = nameOf('[data-id="turn-2"]');
    const shotText = routeText()!;
    await go('show:pickup');
    const pickupHidden = [...document.querySelectorAll('.pickup-when b [aria-hidden="true"]')].map(
      el => el.textContent
    );
    const pickupSr = [...document.querySelectorAll('.pickup-when b .sr-only')].map(el => el.textContent);
    await go('send-driver');
    const driverMsg = share.mock.calls[0]?.[0]?.text ?? '';
    await go('shut');
    return {
      legTimes,
      legNames,
      headHidden,
      headSr,
      valuesHidden,
      valuesSr,
      tp1Label,
      tp2Label,
      tp1Name,
      tp2Name,
      shotText,
      pickupHidden,
      pickupSr,
      driverMsg
    };
  };

  const plain = await inspect(2900);
  expect(plain.legTimes.every(t => !t.startsWith('≈'))).toBe(true);
  expect(plain.legNames.every(n => !n.includes('about'))).toBe(true);
  expect([
    plain.headHidden,
    plain.headSr,
    plain.valuesHidden,
    plain.valuesSr,
    plain.pickupHidden,
    plain.pickupSr
  ]).toEqual([[], [], [], [], [], []]);
  expect([plain.tp1Label, plain.tp2Label, plain.tp1Name, plain.tp2Name]).toEqual([
    expect.stringMatching(/^\d\d:\d\d$/),
    expect.stringMatching(/^\d\d:\d\d$/),
    expect.stringMatching(/^Turnpoint 1, \d\d:\d\d$/),
    expect.stringMatching(/^Turnpoint 2, \d\d:\d\d$/)
  ]);
  expect([plain.shotText.includes('≈'), plain.driverMsg.includes('≈')]).toEqual([false, false]);

  const rough = await inspect(3100);
  expect([rough.legTimes[0]!.startsWith('≈'), rough.legTimes[1]!.startsWith('≈')]).toEqual([false, true]);
  expect([rough.legNames[0]!.includes('about'), rough.legNames[1]!.includes('arrive about ')]).toEqual([false, true]);
  expect([rough.headHidden, rough.headSr, rough.valuesHidden, rough.valuesSr]).toEqual([
    ['≈'],
    ['about '],
    ['≈'],
    ['about ']
  ]);
  expect([rough.tp1Label, rough.tp2Label, rough.tp1Name, rough.tp2Name]).toEqual([
    expect.stringMatching(/^\d\d:\d\d$/),
    expect.stringMatching(/^≈\d\d:\d\d$/),
    expect.stringMatching(/^Turnpoint 1, \d\d:\d\d$/),
    expect.stringMatching(/^Turnpoint 2, about \d\d:\d\d$/)
  ]);
  expect([rough.pickupHidden, rough.pickupSr]).toEqual([['≈'], ['about ']]);
  expect([rough.shotText.includes('–≈'), rough.driverMsg.includes('≈')]).toEqual([true, true]);
});
