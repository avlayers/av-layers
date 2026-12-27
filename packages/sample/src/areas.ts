/** Offline areas of the sample. They load by a timer, without a server. */
import type { Areas, Extent, SavedArea } from '@av/feed';
import { distance, xy } from '@av/pilot';
import { HOUR_MS } from '@av/sky/math';
import { ROUTES } from './region.ts';

const MB = 1_000_000;
const ROOM = 200 * MB;
const DAYS = 3;
/** Share that is loaded per step of the timer. */
const STEP = 0.04;
const TICK_MS = 160;
/** Size in MB per square unit and per km of a line, and the least of both. */
const MB_SQUARE = 0.0005;
const MB_KM = 0.62;
const MIN = { box: 4, line: 6 };

const square = (lat: number, lon: number, side: number): Extent => {
  const [x, y] = xy(lat, lon);
  return { box: [x - side / 2, y - side / 2, x + side / 2, y + side / 2] };
};
function weigh(extent: Extent): number {
  if ('box' in extent) {
    const [x0, y0, x1, y1] = extent.box;
    return Math.max(MIN.box, Math.round((x1 - x0) * (y1 - y0) * MB_SQUARE)) * MB;
  }
  const metres = extent.line.reduce((sum, at, i) => sum + (i ? distance(extent.line[i - 1]!, at) : 0), 0);
  return Math.max(MIN.line, Math.round((metres / 1000) * MB_KM)) * MB;
}

/** `first` is midnight of the first day. `tell` is called after every change. */
export function createAreas(first: number, tell: () => void) {
  const line = ROUTES[2]!;
  const area = (id: string, name: string, extent: Extent, made: number): SavedArea => ({
    id,
    name,
    extent,
    bytes: weigh(extent),
    made,
    days: DAYS,
    share: 1,
    stopped: false
  });
  const whole = (id: string, name: string, extent: Extent, hours: number): SavedArea =>
    area(id, name, extent, first + hours * HOUR_MS);
  let list: readonly SavedArea[] = [
    whole('stubai', 'Stubai', square(47.105, 11.245, 265), 8),
    whole('achensee', 'Achensee', square(47.455, 11.72, 235), -14),
    whole('karwendel', line.name, { line: line.pts.map(([lat, lon]) => xy(lat, lon)) }, 8)
  ];
  let count = 0;
  /** Returns the same object while nothing changed. */
  let shown: Areas | null = null;
  const put = (next: readonly SavedArea[]): void => {
    list = next;
    shown = null;
    tell();
  };
  const change = (id: string, to: Partial<SavedArea>): void =>
    put(list.map(one => (one.id === id ? { ...one, ...to } : one)));
  const load = (id: string): void => {
    const own = list.find(one => one.id === id);
    if (!own || own.stopped || own.share >= 1) return;
    change(id, { share: Math.min(1, own.share + STEP) });
    setTimeout(() => load(id), TICK_MS);
  };
  return {
    now(ms: number): Areas {
      shown ??= {
        list,
        room: ROOM,
        weigh,
        keep(name, extent) {
          count++;
          const id = `area${count}`;
          put([{ ...area(id, name, extent, ms), share: 0.01 }, ...list]);
          load(id);
        },
        refresh(id) {
          const own = list.find(one => one.id === id);
          if (!own) return;
          change(id, { stopped: false, made: ms, share: own.stopped ? own.share : 0.01 });
          load(id);
        },
        stop: id => change(id, { stopped: true }),
        drop: id => put(list.filter(one => one.id !== id))
      };
      return shown;
    }
  };
}
