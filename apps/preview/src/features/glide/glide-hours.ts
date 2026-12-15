import { effect, type ReadonlySignal } from '@preact/signals';
import type { GeoPoint, PinnedBuild, UnitSystem } from '@av/client';
import { WindDataSource } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import { apiBaseUrl, type Services } from '../../app/services';
import { constrainedNetwork } from '../../platform/network';
import { lruSet } from '../../platform/lru';
import { windField, type WindField } from './glide-wind';
import { arrivalColour, formatClearance } from './glide-scale';
import type { loadTerrain } from './glide-terrain';
import { trace, type Settings } from './glide-view';
import type { HourTerrain } from './glide-hours.worker';

/** Keep the visible day's wind fields. The shared cache owns tile bytes. */
export function launchHours(services: Services, build: PinnedBuild, at: GeoPoint) {
  const frames = renderedFrames(build.manifest);
  const winds = new Map<string, WindField>();
  async function read(frame: string, signal: AbortSignal, priority: 'foreground' | 'background') {
    const cached = winds.get(frame);
    if (cached) return cached;
    const source = new WindDataSource(apiBaseUrl, {
      cache: services.windCache, request: services.forecastScheduler.request, budget: services.preparationBudget, priority
    });
    try {
      const field = await windField(source, build, frame, at, signal);
      if (!field || signal.aborted) return null;
      lruSet(winds, frame, field, 32);
      return field;
    } catch { return null; }
    finally { source.dispose(); }
  }
  return { frames, read, winds, arrivals: new Map<string, number | null>() };
}

/** Decorate the existing hour cells. One background read and solve at a time, nearest visible hour first. */
export function markHours(root: HTMLElement, hours: ReturnType<typeof launchHours>,
  pin: { surface: Awaited<ReturnType<typeof loadTerrain>>; at: GeoPoint; settings: Settings },
  selected: ReadonlySignal<string | null>, minimum: ReadonlySignal<number>, units: ReadonlySignal<UnitSystem>) {
  const row = root.querySelector('.ct-cells');
  if (!row || constrainedNetwork() || typeof Worker === 'undefined') return;
  const { surface: { grid, height }, at, settings } = pin;
  const { ground, size, stepM } = grid, index = grid.index(at);
  if (index < 0 || index === ground.length >> 1 || !Number.isFinite(height(at))) return;
  const controller = new AbortController();
  const results = hours.arrivals;
  const cells = () => [...row.querySelectorAll<HTMLElement>('.ct-cell[data-index]')];
  const paint = () => {
    const min = minimum.value, display = units.value;
    for (const cell of cells()) {
      const m = results.get(hours.frames[Number(cell.dataset.index)]?.id ?? '');
      if (m == null) continue;
      cell.style.setProperty('--glide-hour', !(m > 0) ? 'var(--av-text-muted)' : m < min ? 'var(--av-text-warn)' : arrivalColour(m));
      cell.toggleAttribute('data-short', !(m >= min && m > 0));
      cell.title = m > 0 ? formatClearance(m, display) + ' AGL' : 'Out of reach';
    }
  };
  const stop = effect(paint);
  let worker: Worker | undefined, busy = false;
  async function next() {
    if (busy || controller.signal.aborted || !worker) return;
    const current = hours.frames.findIndex(frame => frame.id === selected.peek());
    const [index] = cells().map(cell => Number(cell.dataset.index)).filter(i => !results.has(hours.frames[i]?.id ?? ''))
      .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    if (index === undefined || !hours.frames[index]) return;
    busy = true;
    const wind = await hours.read(hours.frames[index]!.id, controller.signal, 'background');
    if (controller.signal.aborted) return;
    const finish = (value: number | null) => {
      if (controller.signal.aborted) return;
      results.set(hours.frames[index]!.id, value);
      busy = false;
      paint();
      void next();
    };
    if (!wind) { finish(null); return; }
    worker.onmessage = ({ data }: MessageEvent<Float32Array | null>) => {
      const flight = data ? trace(grid, data, at, height) : undefined;
      finish(flight === undefined ? null : flight?.arrival ?? NaN);
    };
    worker.postMessage(wind);
  }
  const observer = new MutationObserver(() => { paint(); void next(); });
  // Wait for the pin or slider to settle before copying a terrain grid.
  const timer = setTimeout(() => {
    worker = new Worker(new URL('./glide-hours.worker.ts', import.meta.url), { type: 'module' });
    worker.postMessage({ ground, size, stepM, index, ...settings } satisfies HourTerrain);
    observer.observe(row, { childList: true });
    void next();
  }, 250);
  return () => {
    clearTimeout(timer);
    controller.abort();
    results.clear();
    worker?.terminate();
    observer.disconnect();
    stop();
    for (const cell of cells()) {
      cell.style.removeProperty('--glide-hour');
      cell.removeAttribute('data-short');
      cell.removeAttribute('title');
    }
  };
}
