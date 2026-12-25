// @vitest-environment happy-dom
/** Deleting all data of the device. Nothing is stored after it, so these tests have a file of their own. */
import { expect, it, vi } from 'vitest';
import { writeBack } from '../src/shell/writeback.ts';
import { eventually, openPhone, quietly } from './phone.ts';

quietly();
const phone = await openPhone();
const store = localStorage;
writeBack(phone.root, store);
/** Longer than the delay before data are stored, ms. */
const PAUSE_MS = 300;

it('asks at another place, so a double tap deletes nothing', async () => {
  await phone.walk(['show:privacy']);
  const buttons = (): readonly HTMLButtonElement[] => [
    ...phone.root.querySelectorAll<HTMLButtonElement>('.words .button')
  ];
  const texts = (): readonly (string | null)[] => buttons().map(({ textContent }) => textContent);
  const tap = async (): Promise<void> => {
    buttons()[0]!.click();
    await phone.settle();
  };
  await tap();
  expect(texts()).toEqual(['Keep data', 'Delete permanently']);
  expect(buttons()[1]!.dataset['act']).toBe('wipe');
  await tap();
  expect(texts()).toEqual(['Delete all data']);
});
it.each([
  { databases: async () => [{ name: 'packs' }], expected: 'packs' },
  /* a browser that cannot list its databases */
  { databases: undefined, expected: 'av-packs' }
])('deletes everything, with the database $expected, and stores nothing until the app is loaded again', async own => {
  const deleted: string[] = [];
  const unregister = vi.fn(async () => true);
  const reopen = vi.fn();
  const { databases, expected } = own;
  const deleteDatabase = (name: string): void => void deleted.push(name);
  vi.stubGlobal('caches', {
    keys: async () => ['av-shell-v1', 'av-forecast'],
    delete: async (name: string) => deleted.push(name)
  });
  vi.stubGlobal('indexedDB', { deleteDatabase, ...(databases && { databases }) });
  vi.stubGlobal('navigator', { ...navigator, serviceWorker: { getRegistrations: async () => [{ unregister }] } });
  vi.spyOn(location, 'replace').mockImplementation(reopen);
  store.setItem('av.install', 'from v1');
  await phone.walk(['open:elfer', 'save', 'close', 'show:privacy']);
  await new Promise(done => setTimeout(done, PAUSE_MS));
  await phone.go('wipe');
  await eventually(() => {
    expect(reopen).toHaveBeenCalledWith(location.pathname);
  });
  dispatchEvent(new Event('pagehide'));
  expect([store.length, deleted, unregister.mock.calls.length]).toEqual([0, ['av-forecast', expected], 1]);
});
