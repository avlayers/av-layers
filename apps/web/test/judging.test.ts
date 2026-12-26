// @vitest-environment happy-dom
/** What the time bar and the marks use while data is missing. */
import { expect, it } from 'vitest';
import { blank, LOADING, mapReading, ready, unserved, valueOf, type Feed } from '@av/feed';
import { bareSpot } from '@av/pilot';
import { minBy } from '@av/sky/math';
import { blow } from '../../../packages/pilot/test/noon.ts';
import { airCallAt, assess, assessSeen } from '../src/core/assessment.ts';
import { dayBars, launchBars, representative } from '../src/core/bars.ts';
import { connect } from '../src/core/feed.ts';
import { S } from '../src/core/state.ts';
import { dayHours, firstHour } from '../src/core/time.ts';
import { setView, viewArea } from '../src/core/view.ts';
import { glideStart } from '../src/glide/start.ts';
import { launchesInView } from '../src/map/launches.ts';
import { faults } from './faults.ts';
import { calmWeek } from './flying.ts';
import { changed, DRY, NOON, openPhone, quietly, sampleFeed, withHours } from './phone.ts';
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
it('checks a landing that is listed, and is incomplete while it is not loaded', async () => {
  await phone.walk(['open:elfer']);
  const dry = calmWeek(feed, {});
  const reasonWith = (landing: ReturnType<Feed['landing']>) => {
    connect(changed(dry, { landing: () => landing }));
    const [own, seen] = [assess(S.site!, NOON), assessSeen(S.site!, NOON)];
    expect(seen.call.reason).toBe(own.call.reason);
    return own.call.reason;
  };
  expect([ready(null), unserved('landings')].map(reasonWith)).toEqual([null, null]);
  expect([LOADING, blank('failed')].map(reasonWith)).toEqual(['landing-unchecked', 'landing-unchecked']);
  connect(feed);
});
it('keeps the central launch while the map moves', async () => {
  connect(sampleFeed({ gaps: true }));
  await phone.walk([]);
  const { id } = representative()!;
  const next = launchesInView().find(({ spot }) => spot.id !== id)!.spot;
  const view = { ...viewArea(), scale: S.map.k, north: 0, isDark: false, has: () => true };
  [S.map.x, S.map.y] = next.at;
  setView('map', { ...view, isMoving: true });
  expect(representative()!.id).toBe(id);
  setView('map', { ...view, isMoving: false });
  expect(representative()!.id).toBe(next.id);
  connect(feed);
});
it('assesses the air at the greater one of two heights', async () => {
  await phone.walk(['open:elfer']);
  const { at } = S.site!;
  connect(
    withHours(feed, hour => {
      if (!hour) return hour;
      const levels = hour.levels.map(level => ({ ...level, ...blow(45, level.z > 2300 ? 80 : 5) }));
      return { ...hour, ...DRY, gust: 1, levels, lift: { ...hour.lift, base: null, clouds: 'none' } };
    })
  );
  const upTo = (z: number): string | null => airCallAt(at, 1800, [1800, z], NOON).reason;
  expect([upTo(1900), upTo(2600)]).toEqual([null, 'wind-far']);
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
  const marks = [...root.querySelectorAll('.mark-pin')].map(mark => mark.getAttribute('aria-label'));
  expect(marks.length).toBeGreaterThan(3);
  expect(marks.every(name => name?.endsWith(', No launch data'))).toBe(true);
  expect(assess(S.saved[0]!, NOON).call.verdict).toBe('unknown');
  await phone.go(`open:${elfer.id}`);
  expect([S.site, S.requested?.name]).toEqual([null, elfer.name]);
  expect(root.querySelector('.nothing [data-act=retry]')).not.toBeNull();
  const hour = (): string | null => root.querySelector('.timebar [role=slider]')!.getAttribute('aria-valuetext');
  expect(hour()).toBe('Thursday 13, 13:00, No data');
  expect(faults(root)).toEqual([]);
  connect(feed);
  await phone.settle();
  expect(S.site?.alt).toBe(1790);
  expect(hour()).not.toMatch(/Unknown/);
});
