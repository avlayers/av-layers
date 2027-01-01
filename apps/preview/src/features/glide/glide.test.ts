import { waitFor } from '~tests/wait-for.js';
import { signal } from '@preact/signals';
import type { PinnedBuild, PointSeries } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { Window } from 'happy-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { installGlide } from './glide';
import { launchHours } from './glide-hours';
import { glideMap } from './glide-map';
import { loadTerrain } from './glide-terrain';
import { metresPerPixel } from '../map/mercator';
import { TERRAIN_TILE_SIZE as TILE } from '@av/client/terrain';

vi.mock('./glide-map', () => ({
  glideMap: vi.fn(() => ({
    editing: () => true, launch: vi.fn(), clear: vi.fn(), draw: vi.fn(), inspect: vi.fn(), status: vi.fn(), ground: vi.fn(),
    probe: vi.fn(), terrain: vi.fn(), separateLabels: vi.fn()
  }))
}));
vi.mock('./glide-terrain', async importOriginal => {
  const actual = await importOriginal<typeof import('./glide-terrain')>();
  return { ...actual, loadTerrain: vi.fn(actual.loadTerrain) };
});
vi.mock('./glide-hours', async importOriginal => {
  const actual = await importOriginal<typeof import('./glide-hours')>();
  return { ...actual, launchHours: vi.fn(actual.launchHours), judgeHours: vi.fn(() => new Map([['a', { mark: 'hazard', word: 'Gusts', glyph: 'gust' }], ['b', { mark: null }]])) };
});

afterEach(() => {
  vi.mocked(glideMap).mockClear();
  vi.mocked(loadTerrain).mockReset();
  vi.mocked(launchHours).mockReset();
});

function previewMap(root: HTMLElement) {
  return {
    getTerrain: vi.fn<() => object | null>(() => null), getBearing: () => 117, isMoving: vi.fn(() => false),
    on: vi.fn(), off: vi.fn(), getCanvas: () => root, project: () => ({ x: 0, y: 0 }),
    fitBounds: vi.fn(), easeTo: vi.fn()
  };
}

it('restores launch after interrupted drags and consumes map clicks without editing pins during Peek', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const root = document.createElement('div');
    const map = previewMap(root);
    root.innerHTML = '<div id="map-controls"></div>';
    const at = { name: 'Ridge', lat: 46, lon: 6 }, moved = { lat: 46.01, lon: 6 };
    const enabled = signal(true), peeking = signal(false), close = vi.fn();
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled, peeking, units: signal('metric'),
      build: signal(null), frame: signal(null), resolving: signal(false), groundTile: async () => null,
      source: vi.fn(), forecast: vi.fn(), close
    }, at);
    const [, drag, aim] = vi.mocked(glideMap).mock.calls[0]!;
    glide.open(at);
    let screenW = 320, screenH = 640;
    Object.defineProperties(root, { clientWidth: { get: () => screenW }, clientHeight: { get: () => screenH } });
    const panel = root.querySelector('.glide-panel')!;
    let top = 258, width = 304, left = 12;
    panel.getBoundingClientRect = () => ({ width, top, left, right: width + left } as DOMRect);
    const overlay = vi.mocked(glideMap).mock.results[0]!.value;
    expect(glide.terrainOffset()).toBeUndefined(); // A held pin owns the pointer before it moves.
    vi.spyOn(overlay, 'editing').mockReturnValue(false);
    expect(glide.terrainOffset()).toEqual([0, -191]);
    const fit = () => root.querySelector<HTMLButtonElement>('[aria-label="Fit glide"]')!.click();
    // Leave the AGL suffix clear of the right rail when a high minimum shrinks the reach.
    fit();
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ offset: [-46.5, -162.5] }), { previewHistory: true });
    screenW = 280; screenH = 568; width = 264; top = 244;
    fit();
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ offset: [-30.5, -105.5] }), { previewHistory: true });
    expect(glide.terrainOffset()).toEqual([0, -110]);
    screenW = 640; screenH = 320; width = 285;
    root.querySelector('#map-controls')!.getBoundingClientRect = () => ({ top: 189 } as DOMRect);
    fit();
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ offset: [94.5, -37] }), { previewHistory: true });
    expect(glide.terrainOffset()).toEqual([0, -41.5]);
    // Matching safe areas on both sides shift the panel and the right rail equally.
    left = 44;
    fit();
    expect(map.easeTo).toHaveBeenLastCalledWith(expect.objectContaining({ offset: [94.5, -37] }), { previewHistory: true });
    screenW = 320; screenH = 640; width = 304; left = 12;
    root.querySelector('#map-controls')!.getBoundingClientRect = () => ({ top: 0 } as DOMRect);
    top = 400;
    expect(glide.terrainOffset()).toBeUndefined();
    top = 258;
    width = 184;
    expect(glide.terrainOffset()).toBeUndefined();
    width = 304;
    peeking.value = true;
    expect(glide.terrainOffset()).toBeUndefined();
    peeking.value = false;
    aim(moved, false);
    expect(glide.terrainOffset()).toBeUndefined();
    win.dispatchEvent(new win.Event('touchcancel'));
    expect(glide.terrainOffset()).toEqual([0, -191]);
    for (const event of ['touchcancel', 'blur', 'suspend']) {
      drag(moved, false);
      expect(glide.terrainOffset()).toBeUndefined();
      expect(glide.launch.peek()).toEqual(at);
      expect(root.textContent).toContain('46.0100°');
      if (event === 'suspend') { enabled.value = false; enabled.value = true; }
      else win.dispatchEvent(new win.Event(event));
      expect(root.textContent).toContain(at.name);
    }
    expect(overlay.status).toHaveBeenLastCalledWith(false, false);
    glide.pick(moved);
    expect(overlay.status).toHaveBeenLastCalledWith(false, true);
    glide.escape();
    expect(overlay.status).toHaveBeenLastCalledWith(false, false);
    const orbit = map.on.mock.calls.find(([event]) => event === 'contextmenu')![1];
    const event = { lngLat: { lat: 46.01, lng: 6 }, preventDefault: vi.fn() };
    map.getTerrain.mockReturnValue({});
    orbit(event);
    expect(event.preventDefault).toHaveBeenCalledOnce();
    expect(glide.viewState()?.from).toEqual(moved);
    glide.open(at);
    map.getTerrain.mockReturnValue(null);
    peeking.value = true;
    expect(glide.pick(moved)).toBe(true);
    orbit(event);
    peeking.value = false;
    glide.escape();
    expect(close).toHaveBeenCalledWith(at);
    glide.open(at);
    drag(moved, true);
    expect(glide.launch.peek()).toEqual(moved);
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

it('falls back to root.clientHeight when #map-controls is absent and disposes WindDataSource on launch change and unmount', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const root = document.createElement('div');
    Object.defineProperty(root, 'clientWidth', { value: 1200 });
    Object.defineProperty(root, 'clientHeight', { value: 800 });
    const map = previewMap(root);
    const sources: Array<{ dispose: ReturnType<typeof vi.fn> }> = [];
    const source = vi.fn(() => {
      const created = {
        load: vi.fn(() => new Promise(() => {})), loadHeights: vi.fn(), sample: vi.fn(), dispose: vi.fn()
      };
      sources.push(created);
      return created as unknown as WindDataSource;
    });
    const build = signal<PinnedBuild | null>({
      manifest: { mapData: true, frames: [{ id: 'a' }] }
    } as unknown as PinnedBuild);
    const at = { name: 'Ridge', lat: 46, lon: 6 };
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build, frame: signal('a'), resolving: signal(false),
      groundTile: async () => null, source, forecast: vi.fn(), close: vi.fn()
    }, at);

    // Open without #map-controls in root; stub panel rect to exercise desktop (non-sheet) padding branch.
    glide.open(at);
    const panel = root.querySelector<HTMLElement>('.glide-panel')!;
    panel.getBoundingClientRect = () => ({ width: 320, height: 400, top: 20, left: 20, right: 340, bottom: 420, x: 20, y: 20, toJSON: () => ({}) });
    map.on.mock.calls.find(([event]) => event === 'resize')![1]();
    // Tagged so an Auto restore survives Glide framing itself (#933).
    expect(map.easeTo).toHaveBeenCalledWith(expect.objectContaining({ offset: [150, 18] }), { previewHistory: true });
    // Flattening the fitted camera can put the launch under the model. An ordinary pan stays put.
    map.easeTo.mockClear();
    map.on.mock.calls.find(([event]) => event === 'move')![1]();
    expect(map.easeTo).not.toHaveBeenCalled();
    const end = map.on.mock.calls.find(([event]) => event === 'moveend')![1];
    end({ originalEvent: { type: 'pointermove' } });
    end({ terrainCamera: 'orbit' });
    map.isMoving.mockReturnValueOnce(true);
    end({ terrainCamera: true });
    await Promise.resolve();
    expect(map.easeTo).not.toHaveBeenCalled();
    // A completed manual move in the same task also owns the camera.
    end({ terrainCamera: true });
    end({ originalEvent: { type: 'pointermove' } });
    await Promise.resolve();
    expect(map.easeTo).not.toHaveBeenCalled();
    end({ terrainCamera: true });
    expect(map.easeTo).not.toHaveBeenCalled();
    await Promise.resolve();
    expect(map.easeTo).toHaveBeenCalledOnce();
    map.project = () => ({ x: 550, y: 250 });
    end({ terrainCamera: true });
    await Promise.resolve();
    expect(map.easeTo).toHaveBeenCalledOnce();

    // A tilted view has no moveend. Recheck the hidden pin only once the ground is raised.
    map.project = () => ({ x: 0, y: 0 });
    const terrain = map.on.mock.calls.find(([event]) => event === 'terrain')![1];
    terrain({ terrain: { exaggeration: 0 } });
    await Promise.resolve();
    expect(map.easeTo).toHaveBeenCalledOnce();
    terrain({ terrain: { exaggeration: 1.25 } });
    await Promise.resolve();
    expect(map.easeTo).toHaveBeenCalledTimes(2);

    expect(sources).toHaveLength(1);
    expect(sources[0]!.dispose).not.toHaveBeenCalled();

    // Moving to a new launch replaces hours and disposes the previous launch's WindDataSource.
    glide.open({ name: 'Peak', lat: 46.2, lon: 6.2 });
    expect(sources[0]!.dispose).toHaveBeenCalledOnce();
    expect(sources).toHaveLength(2);
    expect(sources[1]!.dispose).not.toHaveBeenCalled();

    // Aborting unmounts glide and disposes the active launch's WindDataSource.
    controller.abort();
    expect(sources[1]!.dispose).toHaveBeenCalledOnce();
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

it('clears cached area and shows Retry when transitioning from a loaded hour to No wind data', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  const ground = new Float32Array([500, 500, 500, 500, 900, 500, 500, 500, 500]);
  const grid = {
    ground, size: 3, stepM: 100,
    at: (i: number) => ({ lat: 46 + (1 - Math.floor(i / 3)) * 0.001, lon: 6 + (i % 3 - 1) * 0.001 }),
    index: () => 4,
    corners: [[5.999, 46.001], [6.001, 46.001], [6.001, 45.999], [5.999, 45.999]] as [[number, number], [number, number], [number, number], [number, number]]
  };
  const wind = { size: 3, stepM: 100, levels: [0, 1000], east: new Float32Array(18), north: new Float32Array(18), maxWindMs: 0 };
  const winds = new Map([['h1', wind]]);
  const read = vi.fn(async (hour: string) => hour === 'h1' ? wind : null);

  vi.mocked(loadTerrain).mockResolvedValueOnce({ grid, height: () => 900, preview: () => grid });
  vi.mocked(launchHours).mockReturnValueOnce({
    frames: [{ id: 'h1' }, { id: 'h2' }] as never,
    read, winds, arrivals: new Map(), changed: signal(0), dispose: vi.fn()
  });

  try {
    const root = document.createElement('div');
    const map = previewMap(root);
    root.innerHTML = '<div id="map-controls"></div>';
    const at = { name: 'Ridge', lat: 46, lon: 6 };
    const frame = signal<string | null>('h1');
    const build = signal({ manifest: { mapData: {} } } as never);
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build, frame, resolving: signal(false), groundTile: async () => null,
      source: vi.fn(), forecast: vi.fn(), close: vi.fn()
    }, at);

    glide.open(at);
    await Promise.resolve();
    await Promise.resolve();

    // Hour 1 loaded: area is rendered and cached in lastArea
    expect(root.querySelector('.glide-key')).not.toBeNull();
    expect(root.querySelector('.glide-status')).toBeNull();
    expect(root.querySelector('.glide-panel')?.getAttribute('aria-busy')).toBe('false');

    // Transition to Hour 2 where wind data is missing
    frame.value = 'h2';
    await Promise.resolve();
    await Promise.resolve();

    expect(root.querySelector('.glide-panel')?.getAttribute('aria-busy')).toBe('false');
    expect(root.querySelector('.glide-status')?.textContent).toContain('No wind data');
    expect(root.querySelector('.glide-status button')?.textContent).toBe('Retry');
    expect(root.querySelector('.glide-key')).toBeNull();
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

it('defers auto-fit until 48 km expansion settles rather than fitting during 24 km -> 48 km load', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(w: number, h: number) { this.data = new Uint8ClampedArray(w * h * 4); }
  });
  try {
    const root = document.createElement('div');
    root.innerHTML = '<div id="map-controls"></div>';
    Object.defineProperty(root, 'clientWidth', { value: 1200 });
    Object.defineProperty(root, 'clientHeight', { value: 800 });
    const controls = root.querySelector('#map-controls')!;
    controls.getBoundingClientRect = () => ({ top: 700, bottom: 760, left: 0, right: 1200, width: 1200, height: 60 } as DOMRect);
    const map = previewMap(root);
    // The drop gives enough reach to expand twice, from 12 to 24 to 48 km.
    const at = { name: 'Peak', lat: 0, lon: -0.0002 };
    const highTile = new Int16Array(TILE * TILE).fill(8000);
    const lowTile = new Int16Array(TILE * TILE).fill(0);
    const deferred48: Array<() => void> = [];
    let hold48 = false;
    const groundTile = vi.fn(async (key: string) => {
      if (hold48) await new Promise<void>(resolve => deferred48.push(resolve));
      const [z, x] = key.split('/').map(Number);
      return x! < 2 ** (z! - 1) ? highTile : lowTile;
    });
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build: signal(null), frame: signal(null), resolving: signal(false),
      groundTile, source: vi.fn(), forecast: vi.fn(), close: vi.fn()
    }, at);
    glide.open(at);
    const panel = root.querySelector('.glide-panel')!;
    panel.getBoundingClientRect = () => ({ top: 20, bottom: 420, left: 20, right: 340, width: 320, height: 400 } as DOMRect);
    const overlay = vi.mocked(glideMap).mock.results.at(-1)!.value;
    overlay.draw.mockImplementation((grid: { size: number; stepM: number }) => {
      if ((grid.size >> 1) * grid.stepM === 24000) hold48 = true;
    });
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Still air')?.click();
    await waitFor(() => {
      expect(deferred48.length).toBeGreaterThan(0);
    }, 2000);
    // While 48 km tiles are still in flight, fitBounds must not have fired prematurely.
    expect(map.fitBounds).not.toHaveBeenCalled();
    hold48 = false;
    for (const release of deferred48.splice(0)) release();
    await waitFor(() => {
      const lastGrid = overlay.draw.mock.calls.at(-1)?.[0] as { size: number; stepM: number } | undefined;
      expect(lastGrid && (lastGrid.size >> 1) * lastGrid.stepM).toBe(48000);
      expect(map.fitBounds).toHaveBeenCalledTimes(1);
    }, 2000);
    const [[, ], [east]] = map.fitBounds.mock.calls[0]![0] as [[number, number], [number, number]];
    expect(east).toBeGreaterThan(0.24);
    expect(map.fitBounds.mock.calls[0]![2]).toEqual({ previewHistory: true });
    map.getTerrain.mockReturnValue({});
    root.querySelector<HTMLButtonElement>('[aria-label="Fit glide"]')!.click();
    expect(map.fitBounds).toHaveBeenLastCalledWith(expect.any(Array),
      expect.objectContaining({ bearing: 117, offset: [150, -32] }), { previewHistory: true });
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

interface Draw { radius: number; extent: number; limit: number | null }

async function withStillAir(
  at: { lat: number; lon: number },
  groundTile: Parameters<typeof installGlide>[0]['groundTile'],
  check: (draws: Draw[], setRatio: (ratio: number) => Promise<void>) => Promise<void>
) {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(w: number, h: number) { this.data = new Uint8ClampedArray(w * h * 4); }
  });
  try {
    const draws: Draw[] = [];
    const root = document.createElement('div');
    Object.defineProperty(root, 'clientWidth', { value: 1200 });
    Object.defineProperty(root, 'clientHeight', { value: 800 });
    root.innerHTML = '<div id="map-controls"></div>';
    root.querySelector('#map-controls')!.getBoundingClientRect = () => ({ top: 700 } as DOMRect);
    const map = previewMap(root);
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build: signal(null), frame: signal(null), resolving: signal(false),
      // Cut off a regression before an unbounded sequence of terrain requests can stall the test.
      groundTile: (key, signal) => draws.length >= 6 ? Promise.resolve(null) : groundTile(key, signal),
      source: vi.fn(), forecast: vi.fn(), close: vi.fn()
    }, at);
    glide.open(at);
    root.querySelector('.glide-panel')!.getBoundingClientRect = () => ({ top: 20, right: 340, width: 320 } as DOMRect);
    [...root.querySelectorAll('button')].find(b => b.textContent === 'Still air')?.click();
    const overlay = vi.mocked(glideMap).mock.results.at(-1)!.value;
    overlay.draw.mockImplementation((grid: { size: number; stepM: number }, area: { extentM: number; limit: number | null }) => {
      draws.push({ radius: (grid.size >> 1) * grid.stepM, extent: area.extentM, limit: area.limit });
    });
    await check(draws, async ratio => {
      root.querySelector<HTMLButtonElement>('button[aria-label="Wing settings"]')?.click();
      const ratioInput = await waitFor(() => {
        const el = root.querySelector<HTMLInputElement>('input[aria-label="Glide ratio"]');
        expect(el).not.toBeNull();
        return el!;
      });
      ratioInput.value = String(ratio);
      ratioInput.dispatchEvent(new win.Event('input', { bubbles: true }) as unknown as Event);
    });
    expect(map.fitBounds).toHaveBeenCalledTimes(1);
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
}

function cliff(plateauM: number) {
  const high = new Int16Array(TILE * TILE).fill(plateauM), low = new Int16Array(TILE * TILE).fill(1000);
  return async (key: string) => {
    const [z, x] = key.split('/').map(Number);
    return x! < 2 ** (z! - 1) ? high : low;
  };
}

it('expands to 24 km when reach clips the initial 12 km edge', async () => {
  await withStillAir({ lat: 0, lon: -0.0002 }, cliff(3500), async draws => {
    await waitFor(() => expect(draws.map(d => d.radius)).toEqual([12000, 24000]));
  });
});

it('shrinks the grid after a wing setting reduces reach below 40% of the expanded span', async () => {
  await withStillAir({ lat: 0, lon: -0.0002 }, cliff(3000), async (draws, setRatio) => {
    await waitFor(() => expect(draws.at(-1)?.radius).toBe(24000));
    await setRatio(4);
    await waitFor(() => expect(draws.at(-1)?.radius).toBe(12000));
  });
});

it('settles on the finer clipped reach if a coarser grid loses the launch clearance', async () => {
  const at = { lat: 0, lon: -78.75 };
  await withStillAir(at, async key => {
    const [z, x] = key.split('/').map(Number);
    const pixelM = metresPerPixel(at.lat, z!), centre = (at.lon + 180) / 360 * TILE * 2 ** z!;
    const row = Int16Array.from({ length: TILE }, (_, i) => {
      const d = Math.abs(x! * TILE + i + 0.5 - centre) * pixelM;
      return Math.max(1000, Math.round(3250 - 0.225 * d - 0.095 * Math.max(0, d - 120)));
    });
    const tile = new Int16Array(TILE * TILE);
    for (let y = 0; y < TILE; y++) tile.set(row, y * TILE);
    return tile;
  }, async (draws, setRatio) => {
    await waitFor(() => expect(draws.length).toBeGreaterThanOrEqual(3));
    expect(draws.map(d => d.radius)).toEqual([12000, 24000, 12000]);
    expect(draws.at(-1)).toMatchObject({ extent: 12000, limit: 12000 });
    draws.length = 0;
    await setRatio(10);
    await waitFor(() => expect(draws.some(d => d.radius === 24000)).toBe(true));
    expect(draws.length).toBeLessThan(6);
  });
});

it('shows the default wing settings and launch hazards without a pin', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const root = document.createElement('div');
    root.innerHTML = '<div id="map-controls"></div><div class="ck-cells"><i class="ck-cell" data-index="0"></i></div>';
    const map = previewMap(root);
    const load = vi.fn(async () => ({ layers: [], frames: [] })), release = vi.fn();
    const series = vi.fn(() => ({ loader: { load, dispose: vi.fn() }, release }));
    const source = vi.fn(() => ({ load: () => new Promise(() => {}), dispose: vi.fn() }) as unknown as WindDataSource);
    const build = signal({ manifest: { mapData: true, frames: [{ id: 'a' }] } } as unknown as PinnedBuild);
    const frame = signal('a');
    const at = { name: 'Ridge', lat: 46, lon: 6 };
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build, frame, resolving: signal(false), groundTile: async () => null,
      source, series, forecast: vi.fn(), close: vi.fn()
    }, at);
    glide.open(at);
    const wing = root.querySelector<HTMLButtonElement>('[aria-label="Wing settings"]')!;
    expect(wing.textContent).toContain('8:1+10 m');
    wing.click();
    await Promise.resolve();
    expect(root.querySelector<HTMLInputElement>('[aria-label="Min arrival"]')?.value).toBe('0');
    expect(root.querySelector<HTMLInputElement>('[aria-label="Extra sink"]')?.value).toBe('0');
    expect(root.querySelector('.glide-details')?.textContent).toContain('Sink 1.25 m/s');
    const cell = root.querySelector<HTMLElement>('.ck-cell')!;
    await waitFor(() => expect(cell.hasAttribute('data-hazard')).toBe(true));
    expect(cell.title).toBe('Gusts');
    const mark = () => root.querySelector('.glide-modes [role="img"]');
    expect(mark()?.getAttribute('aria-label')).toBe('Launch · Gusts');
    expect(mark()?.querySelector('svg')).toBeTruthy();
    root.querySelector<HTMLButtonElement>('.glide-modes button')!.click();
    expect(mark()?.getAttribute('aria-label')).toBe('Launch · Gusts');
    frame.value = 'b';
    expect(mark()).toBeNull();
    frame.value = 'missing';
    expect(mark()?.textContent).toBe('?');
    frame.value = 'a';
    vi.mocked(glideMap).mock.calls.at(-1)![1]({ ...at, lat: 46.01 }, false);
    expect(mark()?.getAttribute('aria-label')).toBe('Launch · Unchecked');
    win.dispatchEvent(new win.Event('touchcancel'));
    expect(mark()?.getAttribute('aria-label')).toBe('Launch · Gusts');
    expect(load).toHaveBeenCalledOnce();
    expect(load).toHaveBeenCalledWith('day', expect.any(AbortSignal), expect.anything());
    controller.abort();
    expect(release).toHaveBeenCalledOnce();
    expect(cell.hasAttribute('data-hazard')).toBe(false);
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

it('writes replace on settled moves, queues plan while pending, and cancels queued plan on move (#1090)', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('ImageData', class {
    data: Uint8ClampedArray;
    constructor(public width: number, public height: number) { this.data = new Uint8ClampedArray(width * height * 4); }
  });
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());

  const ground = new Float32Array([500, 500, 500, 500, 900, 500, 500, 500, 500]);
  const makeGrid = (origin: { lat: number; lon: number }) => ({
    ground, size: 3, stepM: 100,
    at: (i: number) => ({ lat: origin.lat + (1 - Math.floor(i / 3)) * 0.001, lon: origin.lon + (i % 3 - 1) * 0.001 }),
    index: (p: { lat: number; lon: number }) => {
      const dx = Math.round((p.lon - origin.lon) / 0.001) + 1;
      const dy = 1 - Math.round((p.lat - origin.lat) / 0.001);
      return dx >= 0 && dx < 3 && dy >= 0 && dy < 3 ? dy * 3 + dx : -1;
    },
    corners: [[origin.lon - 0.001, origin.lat + 0.001], [origin.lon + 0.001, origin.lat + 0.001], [origin.lon + 0.001, origin.lat - 0.001], [origin.lon - 0.001, origin.lat - 0.001]] as [[number, number], [number, number], [number, number], [number, number]]
  });
  const wind = { size: 3, stepM: 100, levels: [0, 1000], east: new Float32Array(18), north: new Float32Array(18), maxWindMs: 0 };
  const winds = new Map([['h1', wind]]);
  let resolveWind!: (w: typeof wind | null) => void;
  const read = vi.fn((hour: string) => hour === 'h1' ? Promise.resolve(wind) : new Promise<typeof wind | null>(r => { resolveWind = r; }));

  vi.mocked(loadTerrain).mockImplementation(async origin => {
    const grid = makeGrid(origin);
    return { grid, height: () => 500, preview: () => grid };
  });
  vi.mocked(launchHours).mockImplementation(() => ({
    frames: [{ id: 'h1' }, { id: 'h2' }] as never,
    read, winds, arrivals: new Map(), changed: signal(0), dispose: vi.fn()
  }));

  try {
    const root = document.createElement('div');
    const map = previewMap(root);
    root.innerHTML = '<div id="map-controls"></div>';
    const at = { name: 'Ridge', lat: 46, lon: 6 };
    const movedLaunch = { lat: 46.01, lon: 6.01 };
    const arrivalA = { lat: 46.01, lon: 6.011 };
    const arrivalB = { lat: 46.011, lon: 6.01 };
    const frame = signal<string | null>('h1');
    const build = signal({ manifest: { mapData: {} } } as never);
    const changed = vi.fn(), plan = vi.fn();
    const glide = installGlide({
      root, map: map as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build, frame, resolving: signal(false), groundTile: async () => null,
      source: vi.fn(), forecast: vi.fn(), close: vi.fn(), changed, plan
    }, at);
    const [, moveLaunch, moveArrival] = vi.mocked(glideMap).mock.calls.at(-1)!;

    glide.open(at);
    await waitFor(() => expect(root.querySelector('.glide-key')).not.toBeNull());
    expect(changed).not.toHaveBeenCalled();

    // Dragging launch without finishing does not write history; drag end writes replace once.
    moveLaunch(movedLaunch, false);
    expect(changed).not.toHaveBeenCalled();
    moveLaunch(movedLaunch, true);
    expect(changed).toHaveBeenCalledTimes(1);
    expect(glide.viewState()).toMatchObject({ kind: 'glide', from: movedLaunch });

    // Dragging arrival without finishing does not write history; drag end writes replace once.
    moveArrival(arrivalA, false);
    expect(changed).toHaveBeenCalledTimes(1);
    moveArrival(arrivalA, true);
    expect(changed).toHaveBeenCalledTimes(2);
    expect(glide.viewState()).toMatchObject({ kind: 'glide', from: movedLaunch, to: arrivalA });

    // Neither a late route import nor a new shortcut can use an uncommitted arrival.
    await waitFor(() => expect(root.querySelector('.glide-plan')).not.toBeNull());
    expect(glide.plan()).toBe(true);
    const current = plan.mock.calls[0]![2];
    plan.mockClear();
    moveArrival(arrivalB, false);
    expect(current()).toBe(false);
    expect(glide.plan()).toBe(true);
    expect(plan).not.toHaveBeenCalled();

    // A second finger takes over the drag. The old arrival and the route stay put.
    win.dispatchEvent(new win.PointerEvent('pointerdown', { pointerType: 'touch', isPrimary: false }));
    expect(glide.viewState()?.to).toEqual(arrivalA);
    expect(changed).toHaveBeenCalledTimes(2);

    expect(plan).not.toHaveBeenCalled();

    // Switch hour -> pending. Pressing plan() queues a hand-off that fires once on settle.
    frame.value = 'h2';
    expect(glide.plan()).toBe(true);
    expect(plan).not.toHaveBeenCalled();
    resolveWind(wind);
    await waitFor(() => expect(plan).toHaveBeenCalledTimes(1));

    // Switch hour back to pending via a new unresolved read, queue plan(), then move arrival -> cancelled.
    winds.delete('h2');
    frame.value = 'h1';
    await Promise.resolve();
    frame.value = 'h2';
    expect(glide.plan()).toBe(true);
    moveArrival(arrivalB, true);
    resolveWind(wind);
    await Promise.resolve();
    await Promise.resolve();
    expect(plan).toHaveBeenCalledTimes(1);

    // A warm-looking area cannot lend an old track to a pending hour or a wind gap.
    frame.value = 'h1';
    await Promise.resolve();
    frame.value = 'h2';
    const inspect = vi.mocked(glideMap).mock.results.at(-1)!.value.inspect;
    expect(inspect).toHaveBeenLastCalledWith(arrivalB, null, 'metric', '…', 0, undefined);
    const east = new Float32Array(18).fill(NaN);
    east[4] = east[13] = 0;
    resolveWind({ ...wind, east });
    await waitFor(() => expect(inspect).toHaveBeenLastCalledWith(arrivalB, null, 'metric', 'Wind gap', 0));

    // Escape clears arrival and writes replace.
    const beforeClear = changed.mock.calls.length;
    expect(glide.escape()).toBe(true);
    expect(changed).toHaveBeenCalledTimes(beforeClear + 1);
    expect(glide.viewState()).toMatchObject({ kind: 'glide', from: movedLaunch });

    const custom = { mode: 'Still air', settings: { ratio: 6.5, speedKmh: 32, extraM: 200, extraSinkMs: 1.5, minArrival: 120 } } as const;
    glide.open(movedLaunch, undefined, undefined, custom);
    glide.dismiss();
    glide.open(movedLaunch);
    expect(glide.viewState()).toMatchObject(custom);

    // Explicitly restoring the default-polar Forecast link must reset those picks.
    glide.open(movedLaunch, undefined, undefined, { mode: 'Forecast', settings: { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 } });
    expect(glide.viewState()).toMatchObject({ mode: 'Forecast', settings: { ratio: 8, speedKmh: 36, extraM: 10, extraSinkMs: 0, minArrival: 0 } });
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});

it('renders once per step of the launch\'s day load (#2393)', async () => {
  const win = new Window(), controller = new AbortController();
  vi.stubGlobal('window', win);
  vi.stubGlobal('document', win.document);
  vi.stubGlobal('MutationObserver', win.MutationObserver);
  vi.stubGlobal('requestAnimationFrame', (run: FrameRequestCallback) => run(0));
  vi.stubGlobal('cancelAnimationFrame', vi.fn());
  try {
    const root = document.createElement('div'), on3D = vi.fn();
    let progress: ((series: PointSeries) => void) | undefined;
    const load = vi.fn((_span: string, _signal: AbortSignal, { onProgress }: { onProgress?: (series: PointSeries) => void }) => { progress = onProgress; return new Promise<PointSeries>(() => {}); });
    const series = vi.fn(() => ({ loader: { load, dispose: vi.fn() }, release: vi.fn() }));
    const source = vi.fn(() => ({ load: () => new Promise(() => {}), dispose: vi.fn() }) as unknown as WindDataSource);
    const at = { name: 'Ridge', lat: 46, lon: 6 };
    const glide = installGlide({
      root, map: previewMap(root) as never, signal: controller.signal, enabled: signal(true), peeking: signal(false),
      units: signal('metric'), build: signal({ manifest: { mapData: true, frames: [{ id: 'a' }] } } as unknown as PinnedBuild),
      frame: signal('a'), resolving: signal(false), groundTile: async () => null, source, series, on3D, forecast: vi.fn(), close: vi.fn()
    }, at);
    glide.open(at);
    await waitFor(() => expect(progress).toBeDefined());
    for (const step of [1, 2]) {
      const before = on3D.mock.calls.length, day = { layers: [], frames: [], step } as unknown as PointSeries;
      progress!(day);
      expect(on3D.mock.calls.length - before).toBe(1);
      expect(on3D.mock.lastCall![0].at(-1)).toBe(day);
    }
  } finally {
    controller.abort();
    await win.happyDOM.close();
  }
});
