// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { unserved } from '@av/feed';
import { readLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { connect } from '../src/core/world.ts';
import { directions } from '../src/places/directions.ts';
import { follow } from '../src/places/follow.ts';
import { faults } from './faults.ts';
import { changed, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const SENT = '?site=47.09860,11.32430&by=student&limits=15,20,15,1.2,300&sent=2026-08-12T18:00Z&t=2026-08-13T10:00Z';

it("shows a sent link first, judged as it was sent, and then the map with the reader's own limits", async () => {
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

it('sends the driver where the glide goes, and never to the launch', async () => {
  connect(changed(phone.feed, { landing: () => unserved('landings'), landings: () => unserved('landings') }));
  const drive = (): string | null | undefined => phone.root.querySelector('.driver a')?.getAttribute('href');
  await phone.walk(['open:elfer', 'show:driver']);
  expect(drive()).toBeUndefined();
  await phone.go('glide');
  expect([S.full, S.pane]).toEqual([null, 'glide']);
  const [x, y] = S.site!.at;
  await phone.go(`glide-to:${x + 8},${y - 8}`, 'show:driver');
  expect(drive()).toBe(directions([x + 8, y - 8]));
  connect(phone.feed);
});
it("gives the reader's own limits back on every way out of a sent link", async () => {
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
