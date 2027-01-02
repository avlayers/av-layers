/** The focus after a row is deleted by keyboard: on the delete of the row in its place, or the last row, or on the list. */
import { expect, it } from 'vitest';
import { ready, valueOf, type SavedArea } from '@av/feed';
import { S } from '@av/state/testing';
import { changed, find, findAll, fullFeed, open, tap, use } from './app.ts';

const all = valueOf(fullFeed.areas())!;
const area = (id: string): SavedArea => ({ ...all.list.find(one => one.id === 'stubai')!, id, name: id });
/** Areas that can be deleted, and delete. */
function withAreas(ids: readonly string[]): void {
  let list = ids.map(area);
  const remove = (id: string): void => {
    list = list.filter(one => one.id !== id);
  };
  use(changed({ savesAreas: true, areas: () => ready({ ...all, list, drop: remove }) }, fullFeed));
}
const focused = (): Element | null => document.activeElement;
const rowOf = (el: Element | null): string | undefined =>
  el?.closest('div.line')?.querySelector('b')?.firstChild?.textContent ?? undefined;
/** Deletes an area with the keyboard: its trash, then Delete. */
async function drop(id: string): Promise<void> {
  const trash = `div.line:has([data-act='area-refresh:${id}']) button:not([data-act])`;
  find(trash).focus();
  await tap(trash);
  expect([rowOf(focused()), focused()?.getAttribute('aria-label')]).toEqual([id, 'Keep']);
  find(`[data-act='area-drop:${id}']`).focus();
  await tap(`[data-act='area-drop:${id}']`);
}
it.each([
  ['the first', 'a', 'b'],
  ['a middle', 'b', 'c'],
  ['the last', 'c', 'b']
])('moves the focus from %s deleted area to the delete of the one in its place', async (_, id, next) => {
  withAreas(['a', 'b', 'c']);
  await open('show:offline');
  await drop(id);
  expect(findAll('div.line').map(rowOf)).not.toContain(id);
  expect([rowOf(focused()), focused()?.getAttribute('aria-label')]).toEqual([next, 'Delete']);
});
it('moves the focus to the list when the only area is deleted', async () => {
  withAreas(['a']);
  await open('show:offline');
  await drop('a');
  expect([findAll('div.line').length, focused()]).toEqual([0, find('.page [data-scroll]')]);
});
it('moves the focus from a deleted route to the star of the one in its place', async () => {
  await open('route', 'route-page:saved');
  const stars = (): HTMLElement[] => [...findAll<HTMLElement>('.route-row [data-act^="route-forget:"]')];
  const [first, second] = stars().map(star => star.dataset['act']!);
  expect(second).toBeDefined();
  find(`[data-act="${first}"]`).focus();
  await tap(`[data-act="${first}"]`);
  expect([S.routes.length, focused()?.getAttribute('data-act')]).toEqual([stars().length, second]);
});
it('leaves the focus alone when a row goes without it', async () => {
  withAreas(['a', 'b']);
  await open('show:offline');
  const add = find('[data-act=frame]');
  add.focus();
  await tap(`div.line:has([data-act='area-refresh:a']) button:not([data-act])`);
  add.focus();
  await tap(`[data-act='area-drop:a']`);
  expect(focused()).toBe(add);
});
