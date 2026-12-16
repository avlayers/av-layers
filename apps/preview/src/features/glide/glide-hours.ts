import { effect, type ReadonlySignal } from '@preact/signals';
import type { GeoPoint, PinnedBuild, UnitSystem } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import { constrainedNetwork } from '../../platform/connection';
import { lruSet } from '../../platform/lru';
import type { WindField } from './glide-wind';
import { windField } from './glide-forecast';
import { arrivalColour, formatClearance } from './glide-scale';
import { radiusM, type loadTerrain } from './glide-terrain';
import { tracePin, type inspectGlide, type Settings } from './glide-view';
import type { HourTerrain } from './glide-hours.worker';

type Priority = 'foreground' | 'background';

/** Keep the visible day's wind fields. The shared cache owns tile bytes. */
export function launchHours(sourceFor: (priority: Priority) => WindDataSource, build: PinnedBuild, at: GeoPoint, spanM = radiusM) {
  const frames = renderedFrames(build.manifest);
  const winds = new Map<string, WindField>();
  const active = new Set<WindDataSource>();
  let disposed = false;
  async function read(frame: string, signal: AbortSignal, priority: Priority) {
    if (disposed || signal.aborted) return null;
    const cached = winds.get(frame);
    if (cached) return cached;
    const source = sourceFor(priority);
    active.add(source);
    try {
      const field = await windField(source, build, frame, at, signal, spanM);
      if (!field || disposed || signal.aborted) return null;
      lruSet(winds, frame, field, 32);
      return field;
    } catch { return null; }
    finally {
      if (active.delete(source)) source.dispose();
    }
  }
  function dispose() {
    if (disposed) return;
    disposed = true;
    for (const source of active) source.dispose();
    active.clear();
  }
  return { frames, read, winds, arrivals: new Map<string, number | null>(), dispose };
}

/** Decorate the existing hour cells. One background read and solve at a time, nearest visible hour first. */
export function markHours(root: HTMLElement, hours: ReturnType<typeof launchHours>,
  pin: { surface: Awaited<ReturnType<typeof loadTerrain>>; at: GeoPoint; settings: Settings },
  selected: ReadonlySignal<string | null>, minimum: ReadonlySignal<number>, units: ReadonlySignal<UnitSystem>,
  settled: () => ReturnType<typeof inspectGlide> | null) {
  const row = root.querySelector('.ct-cells');
  if (!row) return;
  const { surface: { grid, height }, at, settings } = pin;
  const { ground, size, stepM } = grid, index = grid.index(at);
  if (index < 0 || index === ground.length >> 1 || !Number.isFinite(height(at))) return;
  const controller = new AbortController();
  const results = hours.arrivals;
  const cells = () => [...row.querySelectorAll<HTMLElement>('.ct-cell[data-index]')];
  const clear = (cell: HTMLElement) => {
    cell.style.removeProperty('--glide-hour');
    cell.removeAttribute('data-short');
    cell.removeAttribute('title');
  };
  const paint = () => {
    const min = minimum.value, display = units.value;
    for (const cell of cells()) {
      const m = results.get(hours.frames[Number(cell.dataset.index)]?.id ?? '');
      if (m == null) { if (cell.title) clear(cell); continue; }
      cell.style.setProperty('--glide-hour', !(m > 0) ? 'var(--av-text-muted)' : m < min ? 'var(--av-text-warn)' : arrivalColour(m));
      cell.toggleAttribute('data-short', !(m >= min && m > 0));
      cell.title = m > 0 ? formatClearance(m, display) + ' AGL' : 'Out of reach';
    }
  };
  let stop: (() => void) | undefined;
  let worker: Worker | undefined, busy = false, request = 0, activeToken = 0;
  async function next() {
    if (busy || controller.signal.aborted || !worker) return;
    const current = hours.frames.findIndex(frame => frame.id === selected.peek());
    const [index] = cells().map(cell => Number(cell.dataset.index)).filter(i => i !== current && !results.has(hours.frames[i]?.id ?? ''))
      .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    if (index === undefined || !hours.frames[index]) return;
    busy = true;
    const id = hours.frames[index]!.id;
    const wind = await hours.read(id, controller.signal, 'background');
    if (controller.signal.aborted || !worker) { busy = false; return; }
    if (id === selected.peek() || results.has(id)) { busy = false; void next(); return; }
    const finish = (value: number | null) => {
      if (controller.signal.aborted) { busy = false; return; }
      if (!results.has(id)) results.set(id, value);
      busy = false;
      paint();
      void next();
    };
    if (!wind) { finish(null); return; }
    const token = ++request;
    activeToken = token;
    worker.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      if (token !== activeToken) return;
      activeToken = 0;
      const flight = data ? tracePin(grid, data, at, height, { ...settings, field: wind }) : undefined;
      finish(flight === undefined || flight === 'Wind gap' ? null : flight?.arrival ?? NaN);
    };
    worker.postMessage(wind);
  }
  const observer = new MutationObserver(() => { paint(); void next(); });
  // Wait for the pin or slider to settle before copying a terrain grid.
  const timer = setTimeout(() => {
    // The foreground result owns its hour, including recovery after a failed background read.
    stop = effect(() => {
      const hit = settled(), id = selected.peek();
      if (id && hit) results.set(id, hit.flight?.arrival ?? (hit.missing === 'Out of reach' ? NaN : null));
      paint();
    });
    observer.observe(row, { childList: true });
    if (constrainedNetwork() || typeof Worker === 'undefined') return;
    try { worker = new Worker(new URL('./glide-hours.worker.ts', import.meta.url), { type: 'module' }); }
    catch { return; }
    worker.onerror = event => {
      event.preventDefault();
      activeToken = 0;
      busy = false;
      controller.abort();
      worker?.terminate();
      worker = undefined;
    };
    worker.postMessage({ ground, size, stepM, index, ...settings } satisfies HourTerrain);
    void next();
  }, 250);
  return () => {
    clearTimeout(timer);
    activeToken = 0;
    busy = false;
    controller.abort();
    results.clear();
    worker?.terminate();
    worker = undefined;
    observer.disconnect();
    stop?.();
    for (const cell of cells()) clear(cell);
  };
}
