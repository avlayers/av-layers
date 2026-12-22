import { signal } from '@preact/signals';
import type { PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { Window } from 'happy-dom';
import { expect, it, vi } from 'vitest';
import { judgeHours, launchHours, markHours, paintHours } from './glide-hours';
import { cautionItems, hourMarks } from '../point/hazard-items';
import type { GlideTerrain } from './glide-terrain';
import { inspectGlide } from './glide-view';
import { solveGlide } from './glide-model';

vi.mock('../point/hazard-items', () => ({ cautionItems: vi.fn(() => []), hazardItems: () => [{ glyph: 'gust', word: 'Gusts' }, { glyph: 'storm', word: 'Storm nearby' }], hourMarks: vi.fn() }));
vi.mock('@av/client', async original => ({ ...await original<typeof import('@av/client')>(), assessHour: vi.fn(() => ({})) }));

it.each(['network', 'worker start', 'worker error', 'pin released'])('guards pinned hour updates on %s', async failure => {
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
  root.innerHTML = '<div class="ck-cells"><div class="ck-cell" data-index="0"></div><div class="ck-cell" data-index="1"></div></div>';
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
  const at = grid.at(5), settings = { extraM: 100, ratio: 8, speedKmh: 36, minArrival: 0 };
  const surface = { grid, height: () => 0, preview: () => null };
  const hit = inspectGlide(grid, solveGlide({ ...grid, ...settings, eastMs: 0, northMs: 0 }), at, surface.height, settings);
  const selected = signal('a'), settled = signal<typeof hit | null>({ ...hit, flight: null, missing: 'Out of reach' });
  const judged = signal(new Map(['a', 'b'].map(id => [id, { mark: null }])));
  const unpaint = paintHours(root, hours, judged, signal(0), signal('metric'));
  let stop = markHours(root, hours, { at, surface, settings }, selected, () => settled.value);
  try {
    if (failure === 'pin released') {
      vi.advanceTimersByTime(250);
      expect(hours.arrivals.get('a')).toBeNaN();
      stop?.();
      stop = undefined;
      await vi.dynamicImportSettled();
      expect(hours.arrivals.size).toBe(0);
      expect(worker.postMessage).not.toHaveBeenCalled();
      expect(load).not.toHaveBeenCalled();
      return;
    }
    await vi.advanceTimersByTimeAsync(250);
    await vi.dynamicImportSettled();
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
    if (failure !== 'worker start') expect(worker.postMessage).toHaveBeenCalledWith(expect.objectContaining({ minArrival: 0 }));
  } finally {
    stop?.();
    unpaint?.();
    vi.useRealTimers();
    await win.happyDOM.close();
  }
});

it('skips wind requests if the inspector closes while the forecast module loads', async () => {
  const source = { load: vi.fn(), dispose: vi.fn() };
  const build = { manifest: { frames: [{ id: 'a' }] } } as unknown as PinnedBuild;
  const hours = launchHours(() => source as never, build, { lat: 46, lon: 6 });
  const pending = hours.read('a', new AbortController().signal, 'foreground');
  hours.dispose();
  expect(await pending).toBeNull();
  expect(source.load).not.toHaveBeenCalled();
  expect(source.dispose).toHaveBeenCalledOnce();
});

it('disposes completed WindDataSource claims immediately and cancels in-flight reads on dispose()', async () => {
  const created: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
  const makeSource = (load: ReturnType<typeof vi.fn>) => {
    const source = {
      load,
      loadHeights: vi.fn().mockResolvedValue(undefined),
      sample: vi.fn(() => ({ u: 2, v: 0, status: 'valid' })),
      dispose: vi.fn()
    };
    created.push(source);
    return source as unknown as WindDataSource;
  };
  let resolveLoad!: (value: 'ready') => void;
  const sourceFor = vi.fn(() => makeSource(
    created.length === 0 ? vi.fn().mockResolvedValue('ready') : vi.fn(() => new Promise<'ready'>(resolve => { resolveLoad = resolve; }))
  ));
  const build = {
    manifest: { frames: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] }
  } as unknown as PinnedBuild;
  const hours = launchHours(sourceFor, build, { lat: 46, lon: 6 });
  const { signal: active } = new AbortController();

  // Completed reads dispose their WindDataSource immediately so cache claims are released.
  expect(await hours.read('a', active, 'foreground')).not.toBeNull();
  expect(created[0]!.dispose).toHaveBeenCalledOnce();
  // Cached reads reuse hours.winds without creating a new WindDataSource.
  expect(await hours.read('a', active, 'foreground')).not.toBeNull();
  expect(sourceFor).toHaveBeenCalledTimes(1);

  // Mid-flight dispose() immediately disposes the in-flight WindDataSource and resolves read() to null.
  const pending = hours.read('b', active, 'background');
  await vi.dynamicImportSettled();
  expect(created).toHaveLength(2);
  expect(created[1]!.dispose).not.toHaveBeenCalled();
  hours.dispose();
  hours.dispose();
  expect(created[1]!.dispose).toHaveBeenCalledOnce();
  resolveLoad('ready');
  expect(await pending).toBeNull();
  expect(created[1]!.dispose).toHaveBeenCalledOnce();
  expect(hours.winds.has('b')).toBe(false);

  // Post-dispose reads return null without creating a new WindDataSource.
  expect(await hours.read('c', active, 'foreground')).toBeNull();
  expect(sourceFor).toHaveBeenCalledTimes(2);
});

it('ignores stale worker messages across hour transitions and after worker errors', async () => {
  const win = new Window();
  vi.useFakeTimers();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  const worker = { postMessage: vi.fn(), terminate: vi.fn() } as unknown as Worker;
  vi.stubGlobal('Worker', class { constructor() { return worker; } });
  const root = document.createElement('div');
  root.innerHTML = '<div class="ck-cells"><div class="ck-cell" data-index="0"></div><div class="ck-cell" data-index="1"></div><div class="ck-cell" data-index="2"></div></div>';
  const build = { manifest: { frames: [{ id: 'a' }, { id: 'b' }, { id: 'c' }] } } as unknown as PinnedBuild;
  const grid: GlideTerrain = {
    ground: new Float32Array(9), size: 3, stepM: 40, index: () => 5,
    at: i => ({ lat: 0, lon: (i - 4) / 3000 }), corners: [[0, 1], [1, 1], [1, 0], [0, 0]]
  };
  const hours = launchHours(() => ({ load: vi.fn(), dispose: vi.fn() }) as unknown as WindDataSource, build, grid.at(4));
  const field = { size: 3, stepM: 1500, east: new Float32Array(9), north: new Float32Array(9), levels: [100], maxWindMs: 0 };
  hours.winds.set('b', field);
  hours.winds.set('c', field);
  const at = grid.at(5), settings = { extraM: 100, ratio: 8, speedKmh: 36 };
  const surface = { grid, height: () => 0, preview: () => null };
  const stop = markHours(root, hours, { at, surface, settings }, signal('a'), () => null);
  try {
    await vi.advanceTimersByTimeAsync(250);
    await vi.dynamicImportSettled();
    // Worker is now solving 'b'. Capture its handler before completing 'b'.
    const handlerB = worker.onmessage!;
    handlerB.call(worker, { data: null } as MessageEvent);
    await Promise.resolve();
    expect(hours.arrivals.get('b')).toBeNull();
    // Worker is now solving 'c'. A stale message for 'b' must not corrupt 'c'.
    expect(hours.arrivals.has('c')).toBe(false);
    handlerB.call(worker, { data: new Float32Array([4, 5]) } as MessageEvent);
    expect(hours.arrivals.has('c')).toBe(false);

    // An error while 'c' is in flight terminates the worker and ignores any late message for 'c'.
    const handlerC = worker.onmessage!;
    worker.onerror!(new Event('error') as ErrorEvent);
    expect(worker.terminate).toHaveBeenCalledOnce();
    handlerC.call(worker, { data: null } as MessageEvent);
    expect(hours.arrivals.has('c')).toBe(false);
  } finally {
    stop?.();
    vi.useRealTimers();
    await win.happyDOM.close();
  }
});

it('marks hazard, storm and unchecked hours from the launch forecast, pinned or not', async () => {
  const win = new Window();
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  const ids = ['a', 'b', 'c', 'd', 'e', 'f'];
  const root = document.createElement('div');
  root.innerHTML = `<div class="ck-cells">${ids.map((_, i) => `<i class="ck-cell" data-index="${i}"></i>`).join('')}</div>`;
  const build = { manifest: { frames: ids.map(id => ({ id })) } } as unknown as PinnedBuild;
  for (const marks of [{ warning: true, unchecked: true }, { storm: true }, { unchecked: true }, {}, {}, { unchecked: true }]) {
    vi.mocked(hourMarks).mockReturnValueOnce({ warning: false, storm: false, unchecked: false, ...marks });
  }
  vi.mocked(cautionItems)
    .mockReturnValueOnce([]).mockReturnValueOnce([]).mockReturnValueOnce([]).mockReturnValueOnce([])
    .mockReturnValueOnce([{ glyph: 'gust', word: 'Gusts' }])
    .mockReturnValueOnce([{ glyph: 'wind-aloft', word: 'Wind aloft' }]);
  const series = { layers: [], frames: ids.map(id => ({ id })) } as never;
  const hours = launchHours(() => ({ load: vi.fn(), dispose: vi.fn() }) as unknown as WindDataSource, build, { lat: 0, lon: 0 });
  const judged = signal<ReturnType<typeof judgeHours> | null>(judgeHours(series, build));
  const cell = (id: string) => root.querySelector<HTMLElement>(`[data-index="${ids.indexOf(id)}"]`)!;
  const stop = paintHours(root, hours, judged, signal(100), signal('metric'));
  try {
    // No pin: launch hazards show on cells, caution hours expose mark === 'caution' for GlidePanel, and unchecked+caution preserves '?' (no glyph) + ' · Unchecked'.
    expect(cell('a').hasAttribute('data-hazard')).toBe(true);
    expect(cell('a').title).toBe('Gusts');
    expect(judged.value?.get('a')?.glyph).toBe('gust');
    expect(judged.value?.get('b')?.glyph).toBe('storm');
    expect(judged.value?.get('e')).toEqual({ mark: 'caution', glyph: 'gust', word: 'Gusts' });
    expect(judged.value?.get('f')).toEqual({ mark: 'unchecked', word: 'Wind aloft · Unchecked' });
    expect(cell('b').hasAttribute('data-storm')).toBe(true);
    expect(cell('b').title).toBe('Storm nearby');
    for (const id of ['c', 'd']) expect([...cell(id).attributes].map(a => a.name)).toEqual(['class', 'data-index']);
    expect(cell('e').hasAttribute('data-caution')).toBe(false);
    // A pin colours the other hours, dimmed where the launch's hour is unchecked, and marks caution hours with data-caution.
    for (const id of ids) hours.arrivals.set(id, 200);
    hours.changed.value++;
    expect(cell('a').style.getPropertyValue('--glide-hour')).toBe('');
    expect(cell('b').style.getPropertyValue('--glide-hour')).toBe('');
    expect(cell('c').hasAttribute('data-unchecked')).toBe(true);
    expect(cell('d').hasAttribute('data-unchecked')).toBe(false);
    expect(cell('d').hasAttribute('data-caution')).toBe(false);
    expect(cell('d').style.getPropertyValue('--glide-hour')).not.toBe('');
    expect(cell('d').title).toBe('200 m AGL');
    expect(cell('e').hasAttribute('data-caution')).toBe(true);
    expect(cell('e').style.getPropertyValue('--glide-hour')).not.toBe('');
    expect(cell('e').title).toBe('200 m AGL · Gusts');
    expect(cell('f').hasAttribute('data-unchecked')).toBe(true);
    expect(cell('f').hasAttribute('data-caution')).toBe(true);
    expect(cell('f').title).toBe('200 m AGL · Wind aloft · Unchecked');
    // A failed or pending read leaves every hour unchecked.
    judged.value = null;
    expect(cell('a').hasAttribute('data-hazard')).toBe(false);
    expect(ids.every(id => cell(id).hasAttribute('data-unchecked'))).toBe(true);
    stop?.();
    expect(ids.every(id => [...cell(id).attributes].length === 2)).toBe(true);
  } finally {
    stop?.();
    await win.happyDOM.close();
  }
});
