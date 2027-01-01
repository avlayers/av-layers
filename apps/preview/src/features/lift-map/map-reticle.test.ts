import { afterEach, expect, it, vi } from 'vitest';
import { Window } from 'happy-dom';
import { installMapReticle, nearestTurn, reticleParts, windArrow } from './map-reticle';
import type { NumericReadout } from './lift-map-overlay';

const reading = (layer: NumericReadout['layer'], value: number | null, status: NumericReadout['status'] = 'valid'): NumericReadout =>
  ({ build: {} as NumericReadout['build'], layer, frame: 'f', value, status, coarse: false });
// From the south-west, 5.3 m/s: 19 km/h.
const southWest = { u: 3.75, v: 3.75 };

it('reads the dry top behind its badge and the wind on its barb colour, with no height at the ground', () => {
  const parts = reticleParts(reading('usable-lift-agl', 2150), southWest, 'surface', 'metric');
  expect(parts.field).toBe('<span class="tol-badge">▲ Dry top</span>2,150 m');
  // 19 km/h is 10 kt: the green barb tier.
  expect(parts.wind).toBe('<span class="tier-pill" style="--swatch-bg:#78ff78;--swatch-ink:#0f172a">19 km/h</span><span>SW</span>');
  expect(parts).toMatchObject({ tag: '', fromDeg: 225, arrow: '#78ff78', calm: false });
});

it('colours a stronger wind by its tier, tags a wind above the ground, and drops the wind and its tag when wind is hidden', () => {
  // From the south-west at 11.3 m/s: 22 kt, the yellow tier.
  expect(reticleParts(null, { u: 8, v: 8 }, 'surface', 'metric')).toMatchObject({ arrow: '#fde047' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'lift', 'metric').tag).toBe('TOL');
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial')).toMatchObject({ tag: '3.3k' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial', undefined, 'msl')).toMatchObject({ tag: '3.3k MSL' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'metric', undefined, 'msl')).toMatchObject({ tag: '1k MSL' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'surface', 'metric', undefined, 'msl')).toMatchObject({ tag: '' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 'lift', 'metric', undefined, 'msl')).toMatchObject({ tag: 'TOL' });
  // Top of lift with no lift reads surface wind.
  expect(reticleParts(null, { ...southWest, surface: true }, 'lift', 'metric')).toMatchObject({ tag: 'SFC' });
  expect(reticleParts(reading('usable-lift-agl', 2150), southWest, 1000, 'imperial').wind).toContain('12 mph');
  expect(reticleParts(reading('usable-lift-agl', 2150), null, 'lift', 'metric')).toMatchObject({ wind: '', tag: '', fromDeg: null, arrow: null });
});

it('reads no lift as a zero dry top, gives stars as a star and number, puts climb on its colour, and hides the arrow in calm air', () => {
  expect(reticleParts(reading('usable-lift-agl', null, 'no-lift'), null, 'surface', 'metric').field).toBe('<span class="tol-badge">▲ Dry top</span>0');
  expect(reticleParts(reading('star-rating', 3.4), null, 'surface', 'metric').field).toMatch(/<svg .*<\/svg><span>3<\/span>$/);
  // w* 1.5 m/s peaks near 1.9 m/s net climb, as the Windgram and point card show it, in its Moderate band; w* 0.5 m/s never beats glider sink.
  expect(reticleParts(reading('thermal-velocity', 1.5), null, 'surface', 'metric').field).toContain('<span class="tier-pill" style="--swatch-bg:#f2c12e;--swatch-ink:#0f172a">1.9 m/s</span>');
  expect(reticleParts(reading('thermal-velocity', 0.5), null, 'surface', 'metric').field).toContain('<span class="tier-pill">–</span>');
  expect(reticleParts(null, { u: 0.5, v: 0.5 }, 'surface', 'metric')).toMatchObject({ field: '', fromDeg: 225, calm: true });
});

it('swings the arrow the short way round from its last turn', () => {
  expect(nearestTurn(null, 225)).toBe(225);
  expect(nearestTurn(350, 10)).toBe(370);
  expect(nearestTurn(370, 340)).toBe(340);
  expect(nearestTurn(-20, 180)).toBe(-180);
});

it('projects downwind along a pitched slope without changing the meteorological reading', () => {
  const wind = reticleParts(null, { u: 0, v: 6 }, 'surface', 'metric');
  expect(wind.wind).toContain('>S<');
  for (const rotation of [0, 90, 180]) {
    const angle = rotation * Math.PI / 180;
    const map = {
      getPitch: () => 48, getZoom: () => 12,
      project: ([x, y]: [number, number]) => ({ x: x * Math.cos(angle) - y * Math.sin(angle), y: -(x * Math.sin(angle) + y * Math.cos(angle)) / 2 })
    };
    expect(Math.abs(windArrow(map as never, 0, 0, wind.fromDeg!))).toBeCloseTo(rotation);
  }
});

it('skips redundant innerHTML and textContent writes when repeated paints produce identical reticle parts', () => {
  const win = new Window({ url: 'http://localhost/' });
  const doc = win.document as unknown as Document;
  const container = doc.createElement('div');
  doc.body.append(container);
  Object.assign(win, { matchMedia: () => ({ matches: true }) });
  const rafQueue: Array<() => void> = [];
  const origRaf = globalThis.requestAnimationFrame, origCancelRaf = globalThis.cancelAnimationFrame;
  let nextId = 0;
  globalThis.requestAnimationFrame = ((cb: FrameRequestCallback) => { rafQueue.push(() => cb(0)); return ++nextId; }) as typeof requestAnimationFrame;
  globalThis.cancelAnimationFrame = (() => {}) as typeof cancelAnimationFrame;
  const flushRaf = () => { while (rafQueue.length) rafQueue.shift()!(); };

  const handlers = new Map<string, Set<(event?: { originalEvent?: unknown }) => void>>();
  const map = {
    getContainer: () => container,
    getPitch: () => 0,
    getBearing: () => 0,
    getZoom: () => 10,
    project: () => ({ x: 100, y: 100 }),
    unproject: () => ({ lat: 46.000003, lng: 7.000006 }),
    on: (ev: string, fn: (event?: { originalEvent?: unknown }) => void) => { (handlers.get(ev) ?? handlers.set(ev, new Set()).get(ev)!).add(fn); },
    off: (ev: string, fn: (event?: { originalEvent?: unknown }) => void) => { handlers.get(ev)?.delete(fn); }
  };

  let currentReadout: NumericReadout = reading('usable-lift-agl', 2150);
  let currentWind = southWest;
  const reticle = installMapReticle(map as never, {
    read: (lat, lon) => { expect([lat, lon]).toEqual([46, 7.00001]); return currentReadout; },
    wind: () => currentWind,
    height: () => 'lift',
    units: () => 'metric',
    enabled: () => true,
    stays: () => false,
    anchor: () => null,
    bounds: () => ({ top: 0, bottom: 200, width: 200, left: 0, right: 200 })
  });

  try {
    const fieldEl = container.querySelector<HTMLElement>('.reticle-field')!;
    const windEl = container.querySelector<HTMLElement>('.reticle-wind')!;
    const tagEl = container.querySelector<HTMLElement>('.reticle-tag')!;
    const innerDesc = Object.getOwnPropertyDescriptor(win.Element.prototype, 'innerHTML')!;
    const textDesc = Object.getOwnPropertyDescriptor(win.Node.prototype, 'textContent')!;
    let fieldWrites = 0, windWrites = 0, tagWrites = 0;
    Object.defineProperty(fieldEl, 'innerHTML', {
      configurable: true,
      get: () => innerDesc.get!.call(fieldEl),
      set: (value: string) => { fieldWrites++; innerDesc.set!.call(fieldEl, value); }
    });
    Object.defineProperty(windEl, 'innerHTML', {
      configurable: true,
      get: () => innerDesc.get!.call(windEl),
      set: (value: string) => { windWrites++; innerDesc.set!.call(windEl, value); }
    });
    Object.defineProperty(tagEl, 'textContent', {
      configurable: true,
      get: () => textDesc.get!.call(tagEl),
      set: (value: string) => { tagWrites++; textDesc.set!.call(tagEl, value); }
    });

    // First paint populates field, wind, and tag once.
    reticle.hold();
    expect([fieldWrites, windWrites, tagWrites]).toEqual([1, 1, 1]);

    // Repeated paints with identical readout and wind skip redundant DOM writes.
    for (let i = 0; i < 4; i++) {
      reticle.refresh();
      flushRaf();
    }
    expect([fieldWrites, windWrites, tagWrites]).toEqual([1, 1, 1]);

    // Changing only readout rewrites field without touching wind or tag.
    currentReadout = reading('usable-lift-agl', 2400);
    reticle.refresh();
    flushRaf();
    expect([fieldWrites, windWrites, tagWrites]).toEqual([2, 1, 1]);
    expect(fieldEl.innerHTML).toContain('2,400 m');

    // Changing only wind rewrites wind without touching field or tag.
    currentWind = { u: 8, v: 8 };
    reticle.refresh();
    flushRaf();
    expect([fieldWrites, windWrites, tagWrites]).toEqual([2, 2, 1]);
  } finally {
    reticle.destroy();
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
  }
});

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals(); });

/** A touch map whose pans, stops and taps the test drives, with the reticle installed on it. */
function touchWorld(stays: () => boolean) {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] });
  vi.stubGlobal('requestAnimationFrame', (paint: () => void) => { paint(); return 0; });
  const win = new Window({ url: 'http://localhost/' });
  Object.assign(win, { matchMedia: () => ({ matches: true }) });
  const container = win.document.createElement('div') as unknown as HTMLElement;
  win.document.body.append(container as never);
  const handlers = new Map<string, (event?: { originalEvent?: unknown }) => void>();
  const map = {
    getContainer: () => container, getPitch: () => 0, getBearing: () => 0, getZoom: () => 10,
    project: () => ({ x: 100, y: 100 }), unproject: () => ({ lat: 46, lng: 7 }),
    on: (type: string, handler: (event?: { originalEvent?: unknown }) => void) => handlers.set(type, handler), off: () => {}
  };
  let enabled = true;
  const reticle = installMapReticle(map as never, {
    read: () => reading('usable-lift-agl', 2150), wind: () => southWest, height: () => 'lift', units: () => 'metric',
    enabled: () => enabled, stays, anchor: () => null,
    bounds: () => ({ top: 0, bottom: 200, width: 200, left: 0, right: 200 })
  });
  const root = container.querySelector<HTMLElement>('.map-reticle')!;
  const pan = () => { handlers.get('move')!({ originalEvent: {} }); handlers.get('moveend')!(); };
  return { reticle, root, pan, enable: (next: boolean) => { enabled = next; } };
}

it('rests at the centre after a pan while nothing else reads a point, and gives way when something does', () => {
  const { reticle, root, pan } = touchWorld(() => true);
  pan();
  vi.advanceTimersByTime(60_000);
  expect(root.hidden).toBe(false);
  reticle.hide();
  reticle.refresh();
  expect(root.hidden).toBe(true);
});

it('lingers two seconds after a pan while a point is open', () => {
  const { root, pan } = touchWorld(() => false);
  pan();
  vi.advanceTimersByTime(1900);
  expect(root.hidden).toBe(false);
  vi.advanceTimersByTime(200);
  expect(root.hidden).toBe(true);
});

it('waits out a pending model and comes back with the next one without a pan', () => {
  const { reticle, root, pan, enable } = touchWorld(() => true);
  pan();
  enable(false);
  reticle.refresh();
  expect(root.hidden).toBe(true);
  enable(true);
  reticle.refresh();
  expect(root.hidden).toBe(false);
});

it('reads its point for a tap on its chip only soon after the map moved', () => {
  const { reticle, pan } = touchWorld(() => true);
  pan();
  // happy-dom lays nothing out: the chip and map both sit at 0,0 with no size, so a tap at 0,0 is on the chip.
  expect(reticle.pick({ x: 0, y: 0 })).toEqual({ lat: 46, lon: 7 });
  pan();
  vi.advanceTimersByTime(2100);
  expect(reticle.pick({ x: 0, y: 0 })).toBeNull();
});
