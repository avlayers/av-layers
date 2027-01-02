// @vitest-environment happy-dom
import { expect, it, onTestFinished, vi } from 'vitest';
vi.hoisted(() => vi.resetModules());
import { waitingFeed } from '@av/feed';
import { xy } from '@av/pilot';
import { createSampleFeed } from '@av/sample';
import { sampleAssets } from '@av/sample/assets';
import { act, connect, placeText, reset, runBeforeDraw, S, syncClock } from '@av/state';
import '../register.ts';
import { requestPlace } from '../places/open.ts';
import { writeBack } from '../shell/writeback.ts';

it('updates the address after a single launch response with writeback installed before Glide', async () => {
  reset({ hasNoMotion: true });
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
  onTestFinished(() => {
    vi.useRealTimers();
  });
  connect(waitingFeed());
  onTestFinished(writeBack(document.body, null));
  const lat = 47.0986;
  const lon = 11.3243;
  requestPlace({ lat, lon });
  act(`glide-from:${placeText(xy(lat, lon))}`);
  await vi.dynamicImportSettled();
  syncClock();
  runBeforeDraw();
  await vi.advanceTimersByTimeAsync(500);
  expect(S.pane).toBe('glide');
  expect(location.search).not.toContain('glide=');
  connect(createSampleFeed({ assets: sampleAssets() }));
  syncClock();
  runBeforeDraw();
  await vi.advanceTimersByTimeAsync(500);
  expect(S.glide.from?.spot?.id).toBe('elfer');
  expect(new URLSearchParams(location.search).get('glidePolar')).toBe('8,36,10,0,50');
});
