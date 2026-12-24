/** Areas on an invented phone: they load by a clock, not from a server. */
import { type Areas, type Extent, type KeptArea } from '@av/feed';
import { distance, xy } from '@av/pilot';
import { ROUTES } from './region.ts';

const MB = 1_000_000;
const ROOM = 200 * MB;
const DAYS = 3;
const TICK_MS = 160;
const STEP = 0.04;
const HOUR_MS = 3_600_000;
const square = (lat: number, lon: number, side: number): Extent => {
  const [x, y] = xy(lat, lon);
  return { box: [x - side / 2, y - side / 2, x + side / 2, y + side / 2] };
};
const weigh = (extent: Extent): number =>
  'box' in extent
    ? Math.max(4, Math.round((extent.box[2] - extent.box[0]) * (extent.box[3] - extent.box[1]) * 0.0005)) * MB
    : Math.max(
        6,
        Math.round(
          (extent.line.reduce((sum, at, i) => (i ? sum + distance(extent.line[i - 1]!, at) : 0), 0) / 1000) * 0.62
        )
      ) * MB;

export function createAreas(first: number, tell: () => void) {
  const line = ROUTES[2]!;
  const area = (id: string, name: string, extent: Extent, hours: number): KeptArea => ({
    id,
    name,
    extent,
    bytes: weigh(extent),
    made: first + hours * HOUR_MS,
    days: DAYS,
    share: 1,
    stopped: false
  });
  let list: readonly KeptArea[] = [
    area('stubai', 'Stubai', square(47.105, 11.245, 265), 8),
    area('achensee', 'Achensee', square(47.455, 11.72, 235), -14),
    area('karwendel', line.name, { line: line.pts.map(([lat, lon]) => xy(lat, lon)) }, 8)
  ];
  let count = 0;
  const change = (id: string, to: Partial<KeptArea>) => {
    list = list.map(one => (one.id === id ? { ...one, ...to } : one));
    shown = null;
    tell();
  };
  const load = (id: string): void => {
    const own = list.find(one => one.id === id);
    if (!own || own.stopped || own.share >= 1) return;
    change(id, { share: Math.min(1, own.share + STEP) });
    setTimeout(() => {
      load(id);
    }, TICK_MS);
  };
  let shown: Areas | null = null;
  return {
    now(ms: number): Areas {
      return (shown ??= {
        list,
        room: ROOM,
        weigh,
        keep(name, extent) {
          const id = `area${++count}`;
          list = [
            { id, name, extent, bytes: weigh(extent), made: ms, days: DAYS, share: 0.01, stopped: false },
            ...list
          ];
          shown = null;
          load(id);
        },
        refresh(id) {
          const own = list.find(one => one.id === id);
          if (!own) return;
          change(id, { stopped: false, made: ms, share: own.stopped ? own.share : 0.01 });
          load(id);
        },
        stop(id) {
          change(id, { stopped: true });
        },
        drop(id) {
          list = list.filter(one => one.id !== id);
          shown = null;
          tell();
        }
      });
    }
  };
}
