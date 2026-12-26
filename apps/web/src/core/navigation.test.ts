import { beforeEach, expect, it } from 'vitest';
import { closePage, closePane, openPage, openPane, showMap } from './navigation.ts';
import { reset, S } from './state.ts';

beforeEach(() => {
  reset({ t: 13 });
});

it('returns to the pane below, also from another page of the same launch', () => {
  openPane('route');
  S.t = 13.4;
  openPane('launch', { over: true, t: 15 });
  openPane('launch', { page: 'sounding' });
  expect([S.pane, S.page, S.t]).toEqual(['launch', 'sounding', 15]);
  closePane();
  expect([S.pane, S.page, S.t]).toEqual(['route', null, 13.4]);
  closePane();
  expect([S.pane, S.t]).toEqual([null, 13]);
});
it('forgets the pane below if another one opens in its place', () => {
  openPane('glide');
  openPane('launch', { over: true });
  openPane('route');
  closePane();
  expect(S.pane).toBeNull();
});
it('returns to the page before', () => {
  openPage('settings');
  openPage('guide');
  openPage('guide');
  closePage();
  expect(S.full).toBe('settings');
  openPage('guide');
  showMap();
  expect([S.full, S.fullHistory]).toEqual([null, []]);
});
