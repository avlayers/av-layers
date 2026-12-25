/** The checks a forecast makes itself: storms around a place, air that can grow into them, wind above. One column of air does not show them. */
import { assessHour, type ApiClient, type HazardId, type HourAssessment, type PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import type { Risks } from '@av/sky';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import type { Asks } from './asks.ts';

/** Stars a day keeps, at most, where the energy for storms is what limits it. */
const LIMITED = 3;
/** null where the forecast could not check. */
export function risksOf({
  hazards,
  cautions = [],
  advisories,
  stars,
  factor,
  hazardInputs,
  missing,
  lowCloud,
  rain
}: HourAssessment): Risks | null {
  if (!hazards.length && (factor === null || hazardInputs === 'missing' || missing.includes('wind-profile')))
    return null;
  const has = (...ids: readonly HazardId[]): boolean => hazards.some(({ id }) => ids.includes(id));
  const ring = has('storm-ring') ? 1 : 0;
  const strong = cautions.some(id => id !== 'gusts') ? 1 : 0;
  /* a fine grid calls it rain when a shower falls next door */
  const isBeside =
    has('rain') && !(rain.state === 'value' && rain.mmPerHour >= STAR_RATING_PARAMETERS.rainHazardMmPerHour);
  return {
    storm: has('storm', 'storm-nearby') ? 2 : ring,
    grows: advisories.includes('unstable') || (advisories.includes('storm-risk') && (stars ?? 5) <= LIMITED),
    showers: has('showers') || isBeside,
    wind: has('wind-low', 'wind-aloft') ? 2 : strong,
    lowCloud
  };
}

const LAYERS: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'];
/** Hours whose answers are kept, and how long a question waits for a finger to rest, ms. */
const MOST = 30;
const WAIT = 90;
/** undefined while the answer is on its way, null where nobody checked. */
export interface RisksAt {
  readonly of: (place: LatLon) => Risks | null | undefined;
  readonly since: object;
}
/** The risks at places of one frame. */
export type Risky = (build: PinnedBuild, frame: string, places: readonly LatLon[]) => RisksAt;
type Cells = Map<string, Risks | null>;
/** What is known of one frame. */
interface Sheet {
  /** A sheet that was let go and made again asks again. */
  readonly id: number;
  readonly cells: Cells;
  /** A new object whenever there is more to know. */
  since: object;
}

/** Risks for the marks of a map. Launches in one cell of the model share an answer, and one request asks for all cells not known yet. */
export function createRisks(
  api: Pick<ApiClient, 'samples'>,
  asks: Asks,
  cellOf: (build: PinnedBuild, place: LatLon) => string | null
): Risky {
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
    build: PinnedBuild,
    frame: string,
    layers: readonly LayerId[],
    open: readonly (readonly [cell: string, place: LatLon])[],
    signal: AbortSignal
  ): Promise<Cells> => {
    const { maxSampleValues } = build.manifest.descriptors;
    const many = Math.min(MAX_SAMPLE_POINTS, Math.max(1, Math.floor(maxSampleValues / layers.length)));
    const found: Cells = new Map();
    const part = async (_: unknown, i: number): Promise<void> => {
      const asked = open.slice(i * many, (i + 1) * many);
      const points = asked.map(([, { lat, lon }]) => ({ lat, lon }));
      const answer = await api.samples(build, { points, frames: [frame], layers, signal });
      for (const { index, sample } of answer.points) {
        const hour = sample.frames.find(({ id }) => id === frame);
        found.set(asked[index]![0], hour ? risksOf(assessHour(hour, build)) : null);
      }
    };
    await Promise.all(Array.from({ length: Math.ceil(open.length / many) }, part));
    return found;
  };
  return (build, frame, places) => {
    const layers = LAYERS.filter(layer => build.manifest.layers.includes(layer));
    if (!layers.includes('star-rating-reason')) return { of: () => null, since: build };
    const about = `${build.manifest.buildId}|${frame}`;
    const sheet = sheetOf(about);
    const of: RisksAt['of'] = place => {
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
      'risks',
      `${about}|${sheet.id}|${[...open.keys()].join(' ')}`,
      async signal => {
        for (const [cell, risks] of await load(build, frame, layers, [...open], signal)) sheet.cells.set(cell, risks);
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
