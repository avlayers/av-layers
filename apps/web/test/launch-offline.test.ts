/** Download on the Info page of a starred launch, over the launch's area. */
import { afterEach, expect, it, vi } from 'vitest';
import { ready, valueOf, type Areas, type SavedArea } from '@av/feed';
import { S } from '@av/state/testing';
import { changed, find, fullFeed, go, has, nameOf, use } from './app.ts';

const all = valueOf(fullFeed.areas())!;
const elfer = all.list.find(({ id }) => id === 'elfer')!;
/** The sample's areas with the launch's area in another state, and a spy on each read. */
function withLaunch(to: Partial<SavedArea> | null, more: Parameters<typeof changed>[0] = {}) {
  const read = vi.fn(() => ready<Areas>({ ...all, forLaunch: () => to && { ...elfer, ...to } }));
  use(changed({ savesAreas: true, areas: read, ...more }, fullFeed));
  return read;
}
const TILE = '.tiles [data-act^=area-]';
afterEach(async () => {
  S.saved = [];
  await go('shut');
});

it('reads no areas for a launch without a star, and shows no tile', async () => {
  const read = withLaunch({});
  await go('open:elfer', 'page:info');
  expect([has(TILE), read.mock.calls.length]).toEqual([false, 0]);
});
it.each([
  ['whole', {}, 'area-refresh:elfer', 'Saved for offline use, update'],
  ['stopped', { status: 'stopped' }, 'area-refresh:elfer', 'Download for offline use'],
  ['waiting', { status: 'waiting' }, 'area-stop', 'Waiting: Stop downloads'],
  ['active', { status: 'active', progress: 0.42 }, 'area-stop', '42%: Stop downloads']
] as const)('shows a starred launch %s, with what a tap does', async (_, to, act, name) => {
  withLaunch(to);
  await go('open:elfer', 'save', 'page:info');
  expect([find(TILE).dataset['act'], nameOf(TILE)]).toEqual([act, name]);
});
it.each([
  ['stopped', { status: 'stopped' }],
  ['whole', {}]
] as const)("keeps a %s launch's tile off without a link", async (_, to) => {
  withLaunch(to, { online: false });
  await go('open:elfer', 'save', 'page:info');
  expect(find<HTMLButtonElement>(TILE).disabled).toBe(true);
});
it('shows no tile for a star without an area', async () => {
  withLaunch(null);
  await go('open:elfer', 'save', 'page:info');
  expect(has(TILE)).toBe(false);
});
it('shows no tile where the app saves no areas', async () => {
  withLaunch({}, { savesAreas: false });
  await go('open:elfer', 'save', 'page:info');
  expect(has(TILE)).toBe(false);
});
