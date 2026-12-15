import { signal } from '@preact/signals';
import type { PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { launchHours, markHours } from './glide-hours';
import type { GlideTerrain } from './glide-terrain';
import { inspectGlide } from './glide-view';
import { solveGlide } from './glide-model';

it.each(['network', 'worker start', 'worker error'])('restores a blank hour from the selected pin after a %s failure', async failure => {
  const win = new Window();
  vi.useFakeTimers();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  vi.stubGlobal('Worker', class {
    constructor() {
      if (failure === 'worker start') throw new Error('Unavailable');
      return worker;
    }
  });
  const root = document.createElement('div');
  root.innerHTML = '<div class="ct-cells"><div class="ct-cell" data-index="0"></div><div class="ct-cell" data-index="1"></div></div>';
  const cell = root.querySelector<HTMLElement>('[data-index="1"]')!;
  const load = vi.fn().mockRejectedValue(new Error('Offline'));
  const source = { load, dispose: vi.fn() } as unknown as WindDataSource;
  const build = { manifest: { frames: [{ id: 'a' }, { id: 'b' }] } } as unknown as PinnedBuild;
  const grid: GlideTerrain = {
    ground: new Float32Array(9), size: 3, stepM: 40, index: () => 5,
    at: i => ({ lat: 0, lon: (i - 4) / 3000 }), corners: [[0, 1], [1, 1], [1, 0], [0, 0]]
  };
  const hours = launchHours(() => source, build, grid.at(4));
  if (failure === 'worker error') hours.winds.set('b', {
    size: 3, stepM: 1500, east: new Float32Array(9), north: new Float32Array(9), levels: [100], maxWindMs: 0
  });
  const at = grid.at(5), settings = { extraM: 100, ratio: 8, speedKmh: 36 };
  const surface = { grid, height: () => 0, preview: () => null };
  const hit = inspectGlide(grid, solveGlide({ ...grid, ...settings, eastMs: 0, northMs: 0 }), at, surface.height);
  const selected = signal('a'), settled = signal<typeof hit | null>({ ...hit, flight: null, missing: 'Out of reach' });
  const stop = markHours(root, hours, { at, surface, settings }, selected, signal(0), signal('metric'), () => settled.value);
  try {
    await vi.advanceTimersByTimeAsync(250);
    if (failure === 'worker error') {
      worker.onerror!(new Event('error') as ErrorEvent);
      expect(worker.terminate).toHaveBeenCalledOnce();
    }
    if (failure === 'network') expect(hours.arrivals.get('b')).toBeNull();
    expect(hours.arrivals.get('a')).toBeNaN();
    settled.value = null;
    selected.value = 'b';
    expect(cell.title).toBe('');
    settled.value = hit;
    expect(cell.title).toBe('95 m AGL');
    expect(hours.arrivals.get('b')).toBe(95);
    expect(load).toHaveBeenCalledTimes(failure === 'network' ? 1 : 0);
    expect(worker.postMessage).toHaveBeenCalledTimes(failure === 'worker start' ? 0 : failure === 'network' ? 1 : 2);
    settled.value = { ...hit, flight: null, missing: 'Wind gap' };
    expect(cell.style.getPropertyValue('--glide-hour')).toBe('');
  } finally {
    stop?.();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    await win.happyDOM.close();
  }
});
