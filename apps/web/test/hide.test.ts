/** A hidden page may be discarded: it keeps what changed without a command, and no more. */
import { beforeAll, beforeEach, expect, it, onTestFinished, vi } from 'vitest';
import { S } from '@av/state/testing';
import { restore, type Store } from '@av/state/store';
import { VIEW_KEY, WIPE_KEY } from '@av/versions';
import { writeBack } from '../src/shell/writeback.ts';
import { go, open, pass, root } from './app.ts';

/** Longer than the delay before data are stored, ms. */
const REST_MS = 300;
const store: Store = {
  getItem: key => localStorage.getItem(key),
  setItem: (key, text) => localStorage.setItem(key, text),
  removeItem: key => localStorage.removeItem(key)
};
beforeAll(() => writeBack(root, store));
beforeEach(async () => {
  await open();
  restore(store, { language: 'de-AT', zone: 'Europe/Vienna', now: 0 });
  await pass(REST_MS);
  onTestFinished(() => localStorage.clear());
});
const hide = (): void => {
  const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
  document.dispatchEvent(new Event('visibilitychange'));
  hidden.mockRestore();
  document.dispatchEvent(new Event('visibilitychange'));
};
const view = (): string | null => localStorage.getItem(VIEW_KEY);
/* as 3D playback and a camera flight change the hour and the map: no command, no input */
const drift = (): void => {
  S.t += 1;
  S.map.x += 500;
};

it.each(['hidden', 'pagehide'])('writes what changed without a command when %s', async how => {
  await go('layer:climb');
  await pass(REST_MS);
  const [address, stored] = [location.search, view()];
  drift();
  if (how === 'hidden') hide();
  else dispatchEvent(new Event('pagehide'));
  expect(new URLSearchParams(location.search).get('t')).not.toBe(new URLSearchParams(address).get('t'));
  expect(view()).not.toBe(stored);
});
it('writes nothing when nothing changed', async () => {
  await go('layer:climb');
  await pass(REST_MS);
  const setItem = vi.spyOn(store, 'setItem');
  const replaceState = vi.spyOn(history, 'replaceState');
  hide();
  dispatchEvent(new Event('pagehide'));
  expect([setItem.mock.calls, replaceState.mock.calls]).toEqual([[], []]);
});
it('lets a wipe in another window win', async () => {
  await go('open:elfer', 'save', 'close');
  await pass(REST_MS);
  localStorage.clear();
  localStorage.setItem(WIPE_KEY, 'wipe');
  drift();
  hide();
  expect([localStorage.length, view()]).toEqual([1, null]);
});
it('keeps the address of a received link', async () => {
  history.replaceState(null, '', '?their=link');
  S.full = 'pickup';
  await go('layer:climb');
  await pass(REST_MS);
  drift();
  hide();
  expect(location.search).toBe('?their=link');
});
