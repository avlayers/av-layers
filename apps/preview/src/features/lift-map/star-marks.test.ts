import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { signal } from '@preact/signals';
import { STAR_STORM, STAR_WIND, STAR_GUST } from '@av/contracts/wind-data';
import type { PinnedBuild } from '@av/client';
import type { Map as MapLibre } from 'maplibre-gl';
import type { PreviewStore } from '../../stores/app-store';
import { followStarMarks } from './star-marks';

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); vi.unstubAllEnvs(); });

function setup(fromDevice = false) {
  vi.useFakeTimers();
  const { document } = new Window();
  vi.stubGlobal('document', document);
  const container = document.body;
  Object.defineProperties(container, { clientWidth: { value: 600 }, clientHeight: { value: 120 } });
  const events = new Map<string, () => void>();
  const map = {
    getContainer: () => container, isMoving: () => false, unproject: ([x]: number[]) => ({ lat: 1, lng: Math.floor(x! / 150) }),
    on: (key: string, cb: () => void) => events.set(key, cb), off: (key: string) => events.delete(key)
  } as unknown as MapLibre;
  const build = { expiresAtMs: Date.now() + 10000, fromDevice, manifest: { layers: ['star-rating-reason'] } } as PinnedBuild;
  const frame = 'f001', overlay = signal({ displayed: { build, frame, layer: 'star-rating' }, quality: 'detail', viewLoading: false });
  const forecast = signal({ build, selectedFrame: frame, expired: false });
  const intent = signal({ stormMarks: true, windMarks: false, gustMarks: false, liftVisible: true, opacity: 1 });
  const samples = vi.fn().mockRejectedValue(new Error('unavailable'));
  const causes = [STAR_STORM, STAR_WIND, STAR_GUST, 0];
  const stop = followStarMarks(map, { overlay, forecast, intent } as unknown as PreviewStore['view'], (lat, lon) => ({
    layer: 'star-rating', build, frame, value: null, status: 'no-lift', coarse: false,
    hazardCell: { key: String(lon), lat, lon, cause: causes[lon] }
  }), { samples });
  const marks = () => Array.from(container.querySelectorAll('span'), node => node.dataset.cause);
  return { intent, forecast, overlay, samples, stop, marks, events };
}

it('filters native marks without a point request and clears stale pictures on movement and frame changes', () => {
  const { intent, forecast, overlay, samples, stop, marks, events } = setup();
  vi.advanceTimersByTime(200);
  expect(marks()).toEqual(['storm']);
  intent.value = { ...intent.value, windMarks: true, gustMarks: true };
  vi.advanceTimersByTime(200);
  expect(marks()).toEqual(['storm', 'wind', 'gust']);
  events.get('movestart')!();
  expect(marks()).toEqual([]);
  events.get('moveend')!();
  vi.advanceTimersByTime(200);
  expect(marks()).toHaveLength(3);
  overlay.value = { ...overlay.value, quality: 'overview' };
  expect(marks()).toEqual([]);
  overlay.value = { ...overlay.value, quality: 'detail' };
  forecast.value = { ...forecast.value, selectedFrame: 'f002' };
  vi.advanceTimersByTime(200);
  expect(marks()).toEqual([]);
  expect(samples).not.toHaveBeenCalled();
  stop();
  expect(events.size).toBe(0);
});

it.each([true, false])('bounds the local review lookup and preserves known marks on failure (device %s)', async fromDevice => {
  vi.stubEnv('VITE_STAR_REVIEW', 'true');
  const { samples, stop, marks } = setup(fromDevice);
  await vi.advanceTimersByTimeAsync(200);
  expect(samples).toHaveBeenCalledTimes(fromDevice ? 0 : 1);
  if (!fromDevice) expect(samples.mock.calls[0]![1].points).toEqual([{ lat: 1, lon: 3 }]);
  expect(marks()).toEqual(['storm']);
  stop();
  expect(marks()).toEqual([]);
});
