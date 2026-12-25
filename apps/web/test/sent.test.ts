// @vitest-environment happy-dom
import { expect, it } from 'vitest';
import { readLink } from '../src/core/link/index.ts';
import { S } from '../src/core/state.ts';
import { follow } from '../src/places/follow.ts';
import { faults } from './faults.ts';
import { openPhone, quietly } from './phone.ts';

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
