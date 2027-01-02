// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';
vi.hoisted(() => vi.resetModules());
import { valueOf, waitingFeed } from '@av/feed';
import { xy } from '@av/pilot';
import { createSampleFeed, ROUTES } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import {
  S,
  act,
  connect,
  defineLazy,
  lazyCommands,
  isCommand,
  isLoadingCommand,
  reset,
  syncClock
} from '@av/state/testing';
import { h, render } from 'preact';
import { weatherOverlay } from './map/loading.ts';
import { keys, pages } from './register.ts';
import { listen } from './shell/input/index.ts';
import './shell/backbutton.ts';
import './shell/pages.ts';
import './layers/commands.ts';
import { requestPlace } from './places/open.ts';

it('retries a stopped area from the status line before opening Offline', async () => {
  const feed = createSampleFeed({ assets: sampleAssets() });
  connect(feed);
  const areas = () => valueOf(feed.areas())!;
  expect(isCommand('area-retry')).toBe(false);
  expect(areas().busy).toBe(false);
  act('area-retry');
  await vi.dynamicImportSettled();
  expect(areas().busy).toBe(true);
  areas().stop();
});

it("downloads a launch's area from its page before opening Offline", async () => {
  const feed = createSampleFeed({ assets: sampleAssets() });
  connect(feed);
  const elfer = () => valueOf(feed.areas())!.list.find(({ id }) => id === 'elfer')!;
  expect(['area-refresh', 'area-stop'].map(name => lazyCommands().has(name))).toEqual([true, true]);
  act('area-refresh:elfer');
  await vi.dynamicImportSettled();
  expect(elfer().status).not.toBe('whole');
  valueOf(feed.areas())!.stop();
});

it('does not start a route at a replacement pin while both places are loading', async () => {
  connect(waitingFeed());
  S.hasNoMotion = true;
  expect(isCommand('route')).toBe(false);
  const load = lazyCommands().get('route')!;
  const part = load();
  defineLazy(['route'], () => part);
  requestPlace({ lat: 47.21, lon: 11.32 });
  act('route');
  const second = { lat: 48.7, lon: 10.57 };
  requestPlace(second);
  await part;
  expect(isCommand('route')).toBe(true);
  expect(isLoadingCommand()).toBe(false);
  expect([S.pane, S.requested, S.route.points]).toEqual(['launch', second, []]);
});

it('drops a pending Glide when the departure, model or wing position changes', async () => {
  reset({ hasNoMotion: true });
  connect(createSampleFeed({ assets: sampleAssets() }));
  await lazyCommands().get('route')!();
  S.routes = ROUTES.map(({ id, name, pts }) => ({ id, name, points: pts.map(([lat, lon]) => xy(lat, lon)) }));
  act('route-load:stubai');
  syncClock();
  act('route-at:2000');
  const { x, y, k } = S.map;
  act('play');
  expect(S.play).toBe(true);
  act('route-glide');
  expect(S.play).toBe(false);
  expect(isLoadingCommand()).toBe(true);
  expect(S.map).toMatchObject({ x, y, k });
  act('later:1');
  expect(isLoadingCommand()).toBe(false);
  act('later:-1');
  act('route-glide');
  expect(isLoadingCommand()).toBe(true);
  act('model:gfs');
  expect(isLoadingCommand()).toBe(false);
  act('model:');
  act('route-glide');
  expect(isLoadingCommand()).toBe(true);
  act('route-at:8000');
  await vi.dynamicImportSettled();
  expect([S.pane, S.route.along]).toEqual(['route', 8000]);
  act('route-glide');
  expect(S.pane).toBe('glide');
});

it('accepts search and Escape before and after shortcuts load, except during composition', async () => {
  reset({ hasNoMotion: true });
  connect(waitingFeed());
  const root = document.body.appendChild(document.createElement('div'));
  const Search = await pages.search.load();
  listen(root, keys);
  for (const loaded of [false, true]) {
    if (loaded) await keys.load();
    expect(isCommand('charts')).toBe(loaded);
    act('show:search');
    act('search:47.12345,11.34012');
    render(h(Search, {}), root);
    const field = root.querySelector('input')!;
    const press = (key: string, isComposing = false) =>
      field.dispatchEvent(new KeyboardEvent('keydown', { key, isComposing, bubbles: true, cancelable: true }));
    press('Enter', true);
    press('Escape', true);
    expect(S.full).toBe('search');
    press('Enter');
    expect([S.full, S.requested]).toEqual([null, { lat: 47.12345, lon: 11.34012 }]);
    act('show:search');
    press('Escape');
    expect([S.full, S.pane]).toEqual([null, 'launch']);
  }
  render(null, root);
  root.remove();
});

it('loads the weather painter for convergence alone, only on the visible map', async () => {
  reset();
  Object.assign(S.map, { layer: 'call', wind: false, rain: false, cloud: false, meeting: true });
  expect(weatherOverlay(false)).toBeNull();
  await vi.dynamicImportSettled();
  expect(weatherOverlay(true)).toBeNull();
  await vi.dynamicImportSettled();
  expect(weatherOverlay(true)?.drawWeather).toBeTypeOf('function');
});
