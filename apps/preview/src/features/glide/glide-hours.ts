import { effect, signal, untracked, type ReadonlySignal } from '@preact/signals';
import { assessHour, type DisplayUnits, type GeoPoint, type PinnedBuild, type PointSeries } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { renderedFrames } from '@av/contracts/publication';
import { constrainedNetwork } from '../../platform/connection';
import { lruSet } from '../../platform/lru';
import type { GlyphId } from '../../ui/glyphs';
import type { WindField } from './glide-wind';
import { arrivalColour, formatClearance } from './glide-scale';
import { radiusM, type loadTerrain } from './glide-terrain';
import { tracePin, type inspectGlide, type Settings } from './glide-view';
import type { HourTerrain } from './glide-hours.worker';
import { cautionItems, hazardItems, hourMarks } from '../point/hazard-items';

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
      const { windField } = await import('./glide-forecast');
      if (disposed || signal.aborted) return null;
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
  return { frames, read, winds, arrivals: new Map<string, number | null>(), changed: signal(0), dispose };
}

/** How the launch's own forecast marks an hour, as the card judges it. Hours not yet read are unchecked. */
export interface HourJudgement { mark: 'hazard' | 'storm' | 'caution' | 'unchecked' | null; word?: string; glyph?: GlyphId }
const rowCells = (row: Element) => [...row.querySelectorAll<HTMLElement>('.ck-cell[data-index]')];

export function judgeHours(series: PointSeries, build: PinnedBuild): Map<string, HourJudgement> {
  return new Map(series.frames.map(frame => {
    const a = assessHour(frame, build), { warning, storm, unchecked } = hourMarks(a), h = hazardItems(a), caution = cautionItems(a)[0];
    const mark = warning ? 'hazard' : storm ? 'storm' : unchecked ? 'unchecked' : caution ? 'caution' : null;
    const item = warning ? h[0]
      : storm ? h.find(x => x.glyph === 'storm') ?? { glyph: 'storm' as const, word: 'Storm risk' }
      : unchecked ? (caution && { word: caution.word + ' · Unchecked' })
      : caution;
    return [frame.id, { mark, ...item }];
  }));
}

/** Mark the hour cells: a hazard or storm hour by the launch's forecast, else the pinned arrival, dimmed where unchecked. */
export function paintHours(root: HTMLElement, hours: ReturnType<typeof launchHours>,
  judged: ReadonlySignal<ReadonlyMap<string, HourJudgement> | null>, minimum: ReadonlySignal<number>, units: ReadonlySignal<DisplayUnits>) {
  const row = root.querySelector('.ck-cells');
  if (!row) return;
  const paint = (clear = false) => {
    const marks = judged.value, min = minimum.value, display = units.value;
    void hours.changed.value;
    for (const cell of rowCells(row)) {
      const id = hours.frames[Number(cell.dataset.index)]?.id ?? '', judgement = clear ? undefined : marks?.get(id);
      const mark = clear ? null : judgement ? judgement.mark : 'unchecked', blocked = mark === 'hazard' || mark === 'storm';
      const m = clear || blocked ? null : hours.arrivals.get(id), pinned = m != null;
      const set = (k: string, on: boolean) => cell.toggleAttribute('data-' + k, on);
      set('hazard', mark === 'hazard');
      set('storm', mark === 'storm');
      set('unchecked', mark === 'unchecked' && pinned);
      set('caution', !blocked && Boolean(judgement?.word) && pinned);
      set('short', pinned && !(m >= min && m > 0));
      if (!pinned) cell.style.removeProperty('--glide-hour');
      else cell.style.setProperty('--glide-hour', !(m > 0) ? 'var(--av-text-muted)' : m < min ? 'var(--av-text-warn)' : arrivalColour(m));
      const reach = !pinned ? '' : m > 0 ? formatClearance(m, display) + ' AGL' : 'Out of reach';
      const title = clear ? '' : blocked ? judgement?.word ?? '' : [reach, judgement?.word].filter(Boolean).join(' · ');
      if (title) cell.title = title;
      else cell.removeAttribute('title');
    }
  };
  const stop = effect(() => paint());
  const observer = new MutationObserver(() => untracked(() => paint()));
  observer.observe(row, { childList: true });
  return () => {
    stop();
    observer.disconnect();
    paint(true);
  };
}

/** Solve the pinned arrival for each visible hour cell. One background read and solve at a time, nearest visible hour first. */
export function markHours(root: HTMLElement, hours: ReturnType<typeof launchHours>,
  pin: { surface: Awaited<ReturnType<typeof loadTerrain>>; at: GeoPoint; settings: Settings },
  selected: ReadonlySignal<string | null>, settled: () => ReturnType<typeof inspectGlide> | null) {
  const row = root.querySelector('.ck-cells');
  if (!row) return;
  const { surface: { grid, height }, at, settings } = pin;
  const { ground, size, stepM } = grid, index = grid.index(at);
  if (index < 0 || index === ground.length >> 1 || !Number.isFinite(height(at))) return;
  const controller = new AbortController();
  const results = hours.arrivals;
  const paint = () => { hours.changed.value = hours.changed.peek() + 1; };
  let stop: (() => void) | undefined;
  let worker: Worker | undefined, busy = false, request = 0, activeToken = 0;
  async function next() {
    if (busy || controller.signal.aborted || !worker) return;
    const current = hours.frames.findIndex(frame => frame.id === selected.peek());
    const [index] = rowCells(row!).map(cell => Number(cell.dataset.index)).filter(i => i !== current && !results.has(hours.frames[i]?.id ?? ''))
      .sort((a, b) => Math.abs(a - current) - Math.abs(b - current));
    if (index === undefined || !hours.frames[index]) return;
    busy = true;
    const id = hours.frames[index]!.id;
    const wind = await hours.read(id, controller.signal, 'background');
    if (controller.signal.aborted || !worker) { busy = false; return; }
    if (id === selected.peek() || results.has(id)) { busy = false; void next(); return; }
    const finish = (value: number | null) => {
      busy = false;
      if (controller.signal.aborted) return;
      if (!results.has(id)) results.set(id, value);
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
  const observer = new MutationObserver(() => { void next(); });
  const halt = () => {
    activeToken = 0;
    busy = false;
    controller.abort();
    worker?.terminate();
    worker = undefined;
  };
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
    worker.onerror = event => { event.preventDefault(); halt(); };
    worker.postMessage({ ground, size, stepM, index, ...settings } satisfies HourTerrain);
    void next();
  }, 250);
  return () => {
    clearTimeout(timer);
    halt();
    results.clear();
    observer.disconnect();
    stop?.();
    paint();
  };
}
