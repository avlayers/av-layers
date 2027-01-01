// @vitest-environment happy-dom
import { it, expect, vi } from 'vitest';
vi.hoisted(() => vi.resetModules());
import { valueOf, waitingFeed } from '@av/feed';
import { createSampleFeed } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { S, act, connect, defineLazy, lazyCommands, isCommand, isLoadingCommand } from '@av/state';
import './register.ts';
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

it('does not start a route at a replacement pin while both places are loading', async () => {
  connect(waitingFeed());
  S.still = true;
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
