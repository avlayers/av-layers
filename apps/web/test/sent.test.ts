// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { unserved } from '@av/feed';
import { latLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import { connect } from '../src/core/feed.ts';
import { readLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { glideShot } from '../src/share/shot/glide.ts';
import { routeShot } from '../src/share/shot/route.ts';
import { faults } from './faults.ts';
import { changed, openPhone, quietly, withHours } from './phone.ts';

quietly();
const phone = await openPhone();
afterEach(() => connect(phone.feed));
const SENT = '?site=47.09860,11.32430&by=student&limits=15,20,15,1.2,300&sent=2026-08-12T18:00Z&t=2026-08-13T10:00Z';

it('shows a shared forecast with the limits of the sender, then the map with those of the reader', async () => {
  await phone.walk([]);
  const own = S.limits;
  follow(readLink(SENT));
  await phone.settle();
  expect([S.full, S.pilot, S.site?.id]).toEqual(['guest', 'student', 'elfer']);
  expect(phone.root.querySelector('.guest-words')?.textContent).toBe(
    'Checked against student limits: wind 15, gusts 20 km/h.'
  );
  expect(faults(phone.root)).toEqual([]);
  await phone.go('show:guide', 'shut');
  expect(S.full).toBe('guest');
  await phone.go('shut');
  expect([S.full, S.pilot, S.limits, S.sent]).toEqual([null, 'local', own, null]);
});

it('sends the driver to the goal of the glide', async () => {
  connect(changed(phone.feed, { landing: () => unserved('landings'), landings: () => unserved('landings') }));
  const drive = (): string | null | undefined => phone.root.querySelector('.driver a')?.getAttribute('href');
  await phone.walk(['open:elfer', 'show:driver']);
  expect(drive()).toBeUndefined();
  await phone.go('glide');
  expect([S.full, S.pane]).toEqual([null, 'glide']);
  const [x, y] = S.site!.at;
  await phone.go(`glide-to:${x + 8},${y - 8}`, 'show:driver');
  const { lat, lon } = latLon([x + 8, y - 8]);
  expect(drive()).toBe(`https://www.google.com/maps/dir/?api=1&destination=${lat.toFixed(5)}%2C${lon.toFixed(5)}`);
});
describe('the message of a shared picture', () => {
  const glide = async (hour: Parameters<typeof withHours>[1]): Promise<string> => {
    connect(withHours(phone.feed, hour));
    await phone.walk(['open:elfer', 'glide']);
    return glideShot()!.text;
  };
  it('has the verdict in words', async () => {
    const stormy = (hour: Hour | null | undefined) => hour && { ...hour, storm: 3 as const, rain: 8 };
    expect(await glide(stormy)).toMatch(/^No, Thunderstorm\. .*Elfer/);
    await phone.walk(['route', 'route-load:stubai']);
    expect(routeShot()!.text).toMatch(/^No, Thunderstorm\. \d+ km, start 13:00\. Lands about/);
  });
  it('has no arrival height without a wind', async () => {
    expect(await glide(() => null)).toMatch(/^Unknown, No data\. Elfer, [\d.]+ km, Thu 13, 13:00$/);
  });
});
it('restores the limits of the reader', async () => {
  await phone.walk([]);
  const own = S.limits;
  for (const way of ['glide', 'route', 'open:kreuzjoch', 'frame', 'shut:all']) {
    follow(readLink(SENT));
    await phone.settle();
    expect(S.limits).not.toEqual(own);
    await phone.go(way);
    expect([way, S.full, S.limits]).toEqual([way, null, own]);
  }
});
