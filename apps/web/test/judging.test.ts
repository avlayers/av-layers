// @vitest-environment happy-dom
/** What the time bar and the marks use while data is missing. */
import { expect, it } from 'vitest';
import { blank, mapReading, valueOf } from '@av/feed';
import { bareSpot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { airCallAt, assess } from '../src/core/assessment.ts';
import { dayBars, launchBars, representative } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { dayHours, firstHour } from '../src/core/time.ts';
import { glideStart } from '../src/glide/start.ts';
import { launchesInView } from '../src/map/launches.ts';
import { faults } from './faults.ts';
import { changed, NOON, openPhone, quietly, sampleFeed } from './phone.ts';
import { TOW_FIELD } from './screens.ts';

quietly();
const phone = await openPhone();
const { feed, root } = phone;
const tone = (): string | undefined => root.querySelector<HTMLElement>('.head')?.dataset['tone'];
const names = (): (string | null)[] =>
  [...root.querySelectorAll('.mark-pin > span')].map(({ textContent }) => textContent);

it('uses and names the central launch if no server has all launches', async () => {
  await phone.walk([]);
  expect([representative(), names()]).toEqual([null, []]);
  connect(sampleFeed({ gaps: true }));
  await phone.walk([]);
  const { x, y } = S.map;
  const { spot } = minBy(launchesInView(), one => Math.hypot(one.spot.at[0] - x, one.spot.at[1] - y))!;
  expect([representative()?.id, names()]).toEqual([spot.id, [spot.name]]);
  expect(dayBars('main', 2)).toEqual({ state: 'ready', value: launchBars(spot, 2) });
  connect(feed);
});
it('assesses a glide without a landing by its launch, or by the air at its start', async () => {
  connect(sampleFeed({ gaps: true }));
  await phone.walk(['open:elfer', 'glide']);
  const bars = launchBars(S.site!, 0);
  expect(dayBars('main', 0)).toEqual({ state: 'ready', value: bars });
  expect(new Set(bars.map(({ verdict }) => verdict)).size).toBeGreaterThan(1);
  for (const [i, { verdict }] of bars.entries()) {
    S.t = firstHour() + i;
    await phone.settle();
    expect(tone(), `at ${firstHour() + i}`).toBe(verdict);
  }
  expect(root.querySelector('[data-act=glide-wind] b')?.textContent).not.toBe('0');
  S.glide = { ...S.glide, from: { kind: 'spot', at: [S.map.x, S.map.y] }, goal: null, startHeight: 500 };
  await phone.settle();
  const { at, alt, ground, spot } = glideStart()!;
  const air = dayHours().map(hour => airCallAt(at, ground, [alt, alt], hour).verdict);
  expect(spot).toBeNull();
  expect(tone()).toBe(airCallAt(at, ground, [alt, alt], S.t).verdict);
  expect(valueOf(dayBars('main', 0))!.map(({ verdict }) => verdict)).toEqual(air);
  connect(feed);
});
it('starts a glide without an open launch at the height of the central one', async () => {
  const startsAt = async (opens: string): Promise<number> => {
    await phone.walk([]);
    S.still = true;
    await phone.go(opens);
    const { id, at } = S.site!;
    const [x, y] = at;
    await phone.go('close');
    /* close to the centre, so the edge of the sample map has no effect */
    Object.assign(S.map, { x, y, k: 7 });
    await phone.settle();
    await phone.go('glide');
    expect(S.site?.id).toBe(id);
    return S.glide.startHeight;
  };
  expect([await startsAt('open:seegrube'), await startsAt(TOW_FIELD)]).toEqual([10, 400]);
});
it('does not assess places without terrain', async () => {
  const elfer = { id: '47.09860,11.32430', name: 'Elfer', area: '', lat: 47.0986, lon: 11.3243 };
  connect(
    changed(feed, {
      launches: view => mapReading(feed.launches(view), launches => launches.map(bareSpot)),
      spot: () => blank('failed')
    })
  );
  await phone.walk([]);
  S.saved = [bareSpot({ ...elfer, kind: 'launch' })];
  await phone.go('board');
  expect(root.querySelectorAll('.mark-pin').length).toBeGreaterThan(3);
  expect(launchesInView().every(({ assessment: { call } }) => call.verdict === 'unknown')).toBe(true);
  expect(assess(S.saved[0]!, NOON).call.verdict).toBe('unknown');
  await phone.go(`open:${elfer.id}`);
  expect([S.site, S.requested?.name]).toEqual([null, elfer.name]);
  expect(root.querySelector('.nothing [data-act=retry]')).not.toBeNull();
  expect(faults(root)).toEqual([]);
  connect(feed);
  await phone.settle();
  expect(S.site?.alt).toBe(1790);
});
