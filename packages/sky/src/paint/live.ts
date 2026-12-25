/**
 * Measured wind as a streamer. It points downwind, its length is the wind speed with a gap for every 10 km/h, and a thin line shows the
 * gusts. `data-fresh` is the age of the reading.
 */
import { clamp, f, KMH } from '../math.ts';
import { isCalm } from '../rules.ts';
import { circle, group, path, placed } from '../svg.ts';

export interface Measured {
  /** m/s; null if it was not reported. */
  readonly speed: number | null;
  readonly gust: number | null;
  /** Degrees; null when calm or without a vane. */
  readonly from: number | null;
}
export type Fresh = 'live' | 'aging' | 'stale';

interface LiveLook {
  /** Over the limit of the pilot. */
  readonly over?: boolean;
  readonly size?: number;
}
/** The streamer has its full length at this speed, km/h. */
const LONGEST = 65;
/** Distance of a speed from the station, px. */
const along = (kmh: number): number => 8 + clamp(kmh, 0, LONGEST) * 0.56;

function gapsOf(kmh: number): string {
  let d = '';
  for (let v = 10; v < Math.min(kmh, LONGEST) - 2; v += 10) {
    const half = 4.4 - (2.5 * along(v)) / along(kmh);
    d += `M${f(along(v))} ${f(-half)}V${f(half)}`;
  }
  return d;
}
function blowing(kmh: number, gust: number | null): string {
  const long = along(kmh);
  const tip = gust === null ? 0 : along(gust * KMH);
  const body = `M0 -4.4L${f(long)} -1.9A1.9 1.9 0 0 1 ${f(long)} 1.9L0 4.4A4.4 4.4 0 1 1 0 -4.4Z`;
  const thread = tip > long + 4 ? `M${f(long + 2)} 0H${f(tip)}` : '';
  const gaps = gapsOf(kmh);
  return (
    path('streamer halo', body + thread) +
    (thread && path('gusts', thread) + circle('gust-end', tip, 0, 1.5)) +
    path('streamer', body) +
    (gaps && path('streamer-gaps', gaps))
  );
}
/** The mark, centred on the station. */
export function streamer(
  x: number,
  y: number,
  { speed, gust, from }: Measured,
  fresh: Fresh,
  { over = false, size = 1 }: LiveLook = {}
): string {
  const place = (art: string, turn = 0) =>
    group('measured', placed({ x, y, scale: size, turn }, art), { fresh, verdict: over ? 'no' : null });
  if (fresh === 'stale' || speed === null) return place(circle('no-reading', 0, 0, 3.2));
  const station = circle('station', 0, 0, 1.7);
  const kmh = speed * KMH;
  if (isCalm(speed) || from === null) return place(circle('streamer calm', 0, 0, 6.5) + station);
  return place(blowing(kmh, gust) + station, from + 90);
}
