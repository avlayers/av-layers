import { beforeEach, expect, it } from 'vitest';
import { spotOn } from '@av/pilot';
import { closeAll, closePage, closePane, openPage, openPane, showMap } from './navigation.ts';
import { NEW_GLIDE, reset, S } from './state.ts';

const launch = (id: string) =>
  spotOn(null, {
    ...{ id, name: id, area: '', lat: 47, lon: 11, kind: 'launch', alt: 1800 },
    sectors: [2, 2, 2, 2, 2, 2, 2, 2]
  })!;
beforeEach(() => {
  reset({ t: 13 });
});

it('returns to the pane below as it was left', () => {
  openPane('launch');
  const [first, view] = [launch('first'), { x: 10, y: 20, k: 3 }];
  Object.assign(S, { site: first, page: 'sounding', tall: true });
  Object.assign(S.map, view);
  const glide = { ...NEW_GLIDE, goal: [1, 2] as const };
  openPane('glide');
  S.glide = glide;
  openPane('launch');
  expect([S.page, S.tall]).toEqual([null, false]);
  Object.assign(S, { site: launch('second'), glide: NEW_GLIDE });
  Object.assign(S.map, { x: 90, y: 90, k: 1 });
  closePane();
  expect([S.pane, S.glide]).toEqual(['glide', glide]);
  closePane();
  expect([S.pane, S.site, S.page, S.tall, S.returnsTo]).toEqual(['launch', first, 'sounding', true, view]);
  closePane();
  expect([S.pane, S.paneHistory]).toEqual([null, []]);
});
it('opens a pane whole after a folded one', () => {
  openPane('glide');
  S.isFolded = true;
  openPane('route');
  expect(S.isFolded).toBe(false);
  closePane();
  expect(S.isFolded).toBe(true);
});
it('returns to a place that is still loading', () => {
  openPane('launch');
  const requested = { lat: 47, lon: 11 };
  S.requested = requested;
  openPane('glide');
  expect(S.requested).toBeNull();
  closePane();
  expect([S.pane, S.requested]).toEqual(['launch', requested]);
});
it('keeps the last glide and the last cut when another pane returns, for the next time', () => {
  openPane('launch');
  const [glide, zone] = [
    { ...NEW_GLIDE, goal: [1, 2] as const },
    { at: [1, 2] as const, azimuth: 45, id: 'ctr' }
  ];
  openPane('glide');
  S.glide = glide;
  closePane();
  openPane('zone');
  S.zone = zone;
  closePane();
  expect([S.pane, S.glide, S.zone]).toEqual(['launch', glide, zone]);
});
it('returns to the first section of the map when everything is closed, unless the pilot moved the map', () => {
  const [first, fitted] = [
    { x: 10, y: 20, k: 3 },
    { x: 12, y: 21, k: 5 }
  ];
  Object.assign(S.map, first);
  openPane('launch');
  openPane('glide');
  Object.assign(S.map, fitted);
  closeAll();
  expect([S.returnsTo, S.cameFrom]).toEqual([first, null]);
  openPane('glide');
  S.cameFrom = null;
  closeAll();
  expect(S.returnsTo).toBeNull();
});
it('leaves the map at a place found by its name', () => {
  openPage('search');
  openPane('launch');
  closeAll();
  expect(S.returnsTo).toBeNull();
});
it('gives a pane its own time, and the pane below keeps the one it had', () => {
  openPane('route');
  S.t = 13.4;
  openPane('launch', { t: 15 });
  openPane('launch', { page: 'sounding' });
  expect([S.pane, S.page, S.t]).toEqual(['launch', 'sounding', 15]);
  closePane();
  expect([S.pane, S.t]).toEqual(['route', 13.4]);
  closePane();
  expect([S.pane, S.t]).toEqual([null, 13]);
});
it('replaces a launch by the next one, and has no open place on the map alone', () => {
  openPane('route');
  for (const id of ['first', 'second', 'third']) {
    openPane('launch');
    S.site = launch(id);
  }
  expect(S.paneHistory.map(({ pane }) => pane)).toEqual(['route']);
  closePane();
  expect(S.pane).toBe('route');
  closePane();
  expect([S.pane, S.site]).toEqual([null, null]);
});
it('has one route: opening it again drops what was over it', () => {
  openPane('route');
  openPane('launch');
  openPane('glide');
  openPane('route');
  expect([S.pane, S.paneHistory]).toEqual(['route', []]);
  openPane('glide');
  closeAll();
  expect([S.pane, S.paneHistory]).toEqual([null, []]);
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
