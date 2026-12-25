/** What the marks of a map need and no tile holds: the checks a forecast makes itself, how far one sees, and the clouds in the middle. */
import type { ApiClient, FrameSample } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import type { Hour } from '@av/sky';
import type { Asks } from '../asks.ts';
import { cellOf } from '../cells.ts';
import { checksIn, starsIn } from '../risks.ts';
import type { Runs } from '../runs/index.ts';
import { isLeftOut } from '../runs/reach.ts';
import type { Shot } from './door.ts';

export interface Checked extends Pick<Hour, 'risks' | 'sight' | 'stars'> {
  /** Share of the sky, 0 to 1. */
  readonly mid: number | null;
}
const RATED: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'];
const ALONE: readonly LayerId[] = ['visibility', 'cloud-cover-mid'];
/** Hours whose answers are kept, and how long a question waits for a finger to rest, ms. */
const MOST = 30;
const WAIT = 90;
/** undefined while the answer is on its way, null where nobody checked. */
interface ChecksAt {
  readonly of: (place: LatLon) => Checked | null | undefined;
  /** A new object whenever there is more to know. */
  readonly since: object;
}
type Cells = Map<string, Checked | null>;
/** What is known of one hour of a run. */
interface Sheet {
  /** A sheet that was let go and made again asks again. */
  readonly id: number;
  readonly cells: Cells;
  since: object;
}
function checkedIn({ run: { build }, moment }: Shot, frames: readonly FrameSample[]): Checked | null {
  const [now, next] = [moment.now, moment.next].map(({ id }) => frames.find(frame => frame.id === id));
  if (!now || !next) return null;
  const read = (layer: LayerId): number | null => {
    const cell = now.layers[layer];
    return cell?.status === 'valid' ? cell.value : null;
  };
  const mid = read('cloud-cover-mid');
  return {
    risks: checksIn({ now, next }, build).risks,
    sight: read('visibility'),
    stars: starsIn(now),
    mid: mid === null ? null : mid / 100
  };
}

/** Launches in one cell of the model share an answer, and one request asks for all cells not known yet. */
export function createChecks(api: Pick<ApiClient, 'samples'>, asks: Asks, leaveOut: Runs['leaveOut']) {
  const sheets = new Map<string, Sheet>();
  let made = 0;
  const sheetOf = (about: string): Sheet => {
    const sheet = sheets.get(about) ?? { id: ++made, cells: new Map(), since: {} };
    /* the last one looked at stands at the end */
    sheets.delete(about);
    if (sheets.size >= MOST) sheets.delete(sheets.keys().next().value!);
    sheets.set(about, sheet);
    return sheet;
  };
  const load = async (
    shot: Shot,
    layers: readonly LayerId[],
    open: readonly (readonly [cell: string, place: LatLon])[],
    signal: AbortSignal
  ): Promise<Cells> => {
    const { run, moment } = shot;
    const frames = [...new Set([moment.now.id, moment.next.id])];
    const { maxSampleValues } = run.build.manifest.descriptors;
    const most = Math.floor(maxSampleValues / (layers.length * frames.length));
    const many = Math.min(MAX_SAMPLE_POINTS, Math.max(1, most));
    const found: Cells = new Map();
    const part = async (_: unknown, i: number): Promise<void> => {
      const asked = open.slice(i * many, (i + 1) * many);
      const points = asked.map(([, { lat, lon }]) => ({ lat, lon }));
      const answer = await api.samples(run.build, { points, frames, layers, signal });
      for (const { index, sample } of answer.points) {
        const [cell, place] = asked[index]!;
        if (isLeftOut(sample.frames)) leaveOut(run, place);
        found.set(cell, checkedIn(shot, sample.frames));
      }
    };
    await Promise.all(Array.from({ length: Math.ceil(open.length / many) }, part));
    return found;
  };
  return (shot: Shot, places: readonly LatLon[]): ChecksAt => {
    const { build } = shot.run;
    const isServed = (layer: LayerId): boolean => build.manifest.layers.includes(layer);
    const layers = [...(isServed('star-rating-reason') ? RATED : []), ...ALONE].filter(isServed);
    if (!layers.length) return { of: () => null, since: build };
    const sheet = sheetOf(shot.name);
    const of: ChecksAt['of'] = place => {
      const cell = cellOf(build, place);
      return cell === null ? null : sheet.cells.get(cell);
    };
    const open = new Map<string, LatLon>();
    for (const place of places) {
      const cell = cellOf(build, place);
      if (cell !== null && !sheet.cells.has(cell)) open.set(cell, place);
    }
    if (!open.size) return { of, since: sheet.since };
    const answer = asks.ask(
      'checks',
      `${shot.name}|${sheet.id}|${[...open.keys()].join(' ')}`,
      async signal => {
        for (const [cell, checked] of await load(shot, layers, [...open], signal)) sheet.cells.set(cell, checked);
        sheet.since = {};
        return true;
      },
      { most: MOST, wait: WAIT }
    );
    /* no answer: the marks do without, with a dashed edge */
    if (answer.state === 'blank') return { of: place => of(place) ?? null, since: answer };
    return { of, since: sheet.since };
  };
}
export type Checks = ReturnType<typeof createChecks>;
