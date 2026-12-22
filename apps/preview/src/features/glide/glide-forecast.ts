import type { ReadonlySignal } from '@preact/signals';
import type { HourPin, launchHours } from './glide-hours';
import type { HourTerrain } from './glide-hours.worker';
import type { tracePin } from './glide-view';
import type { GeoPoint, PinnedBuild } from '@av/client';
import type { WindDataSource } from '@av/client/wind';
import { WIND_HEIGHTS } from '@av/contracts/wind-data';
import { lonNear, metresPerPixel, tileLat, worldY } from '../map/mercator';
import type { WindField } from './glide-wind';

type WindSource = Pick<WindDataSource, 'load' | 'loadHeights' | 'sample'>;
const levels = [10, ...WIND_HEIGHTS];
const half = 8, size = 2 * half + 1;

/** Copy one hour from the caller's source onto the same Mercator square as the terrain. */
export async function windField(source: WindSource, build: PinnedBuild, frame: string, at: GeoPoint, signal: AbortSignal, spanM: number): Promise<WindField | null> {
  const stepM = spanM / half;
  const world = 512 * metresPerPixel(at.lat, 0) / stepM, y = worldY(at.lat, world);
  const lons = Array.from({ length: size }, (_, i) => lonNear(at.lon + (i - half) / world * 360, 0));
  const lats = Array.from({ length: size }, (_, i) => tileLat(y + (i - half), world));
  const bounds = [lons[0]!, lats[size - 1]!, lons[size - 1]!, lats[0]!] as const;
  if (await source.load({ build, frame, bounds, height: 'surface', overview: true, signal }) !== 'ready') return null;
  await source.loadHeights(WIND_HEIGHTS, signal);
  signal.throwIfAborted();
  const east = new Float32Array(levels.length * size * size).fill(NaN);
  const north = new Float32Array(east.length).fill(NaN);
  let maxSquared = -1, i = 0;
  for (const height of ['surface', ...WIND_HEIGHTS] as const) {
    for (const lat of lats) for (const lon of lons) {
      const { u, v, status } = source.sample(lat, lon, height);
      if (status === 'valid' && u !== null && v !== null) {
        east[i] = u;
        north[i] = v;
        maxSquared = Math.max(maxSquared, u * u + v * v);
      }
      i++;
    }
  }
  // Alpine profiles can lack 20 m while bracketing it at 10 and 100 m. Leave unbounded gaps empty.
  const n = size * size, middle = levels.indexOf(20) * n, high = levels.indexOf(100) * n;
  for (let j = 0; j < n; j++) {
    if (Number.isFinite(east[middle + j])) continue;
    for (const component of [east, north]) {
      component[middle + j] = component[j]! + (component[high + j]! - component[j]!) * (20 - 10) / (100 - 10);
    }
  }
  return maxSquared < 0 ? null : { size, stepM, levels, east, north, maxWindMs: Math.sqrt(maxSquared) };
}

/** Background arrivals share the foreground wind download. The caller owns the selected hour and pin lifetime. */
export function warmHours(row: Element, cells: (row: Element) => HTMLElement[], hours: ReturnType<typeof launchHours>,
  pin: HourPin & { index: number },
  selected: ReadonlySignal<string | null>, trace: typeof tracePin, paint: () => void) {
  const { surface: { grid, height }, at, settings, index } = pin;
  const { ground, size, stepM } = grid;
  const controller = new AbortController();
  const results = hours.arrivals;
  let worker: Worker | undefined, busy = false, request = 0, activeToken = 0;
  async function next() {
    if (busy || controller.signal.aborted || !worker) return;
    const current = hours.frames.findIndex(frame => frame.id === selected.peek());
    const [index] = cells(row).map(cell => Number(cell.dataset.index)).filter(i => i !== current && !results.has(hours.frames[i]?.id ?? ''))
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
      const flight = data ? trace(grid, data, at, height, { ...settings, field: wind }) : undefined;
      finish(flight === undefined || flight === 'Wind gap' ? null : flight?.arrival ?? NaN);
    };
    worker.postMessage(wind);
  }
  const observer = new MutationObserver(() => { void next(); });
  const halt = () => {
    activeToken = 0;
    busy = false;
    observer.disconnect();
    controller.abort();
    worker?.terminate();
    worker = undefined;
  };
  try {
    worker = new Worker(new URL('./glide-hours.worker.ts', import.meta.url), { type: 'module' });
    worker.onerror = event => { event.preventDefault(); halt(); };
    worker.postMessage({ ground, size, stepM, index, ...settings } satisfies HourTerrain);
  } catch { halt(); return; }
  observer.observe(row, { childList: true });
  void next();
  return halt;
}
