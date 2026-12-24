/** The checks a forecast makes itself: storms around a place, air that can grow into them, wind above. One column of air does not show them. */
import { assessHour, type ApiClient, type HazardId, type HourAssessment, type PinnedBuild } from '@av/client';
import type { LayerId } from '@av/contracts/layers';
import { MAX_SAMPLE_POINTS } from '@av/contracts/point-products';
import type { LatLon } from '@av/pilot';
import type { Risks } from '@av/sky';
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
  missing
}: HourAssessment): Risks | null {
  if (!hazards.length && (factor === null || hazardInputs === 'missing' || missing.includes('wind-profile')))
    return null;
  const has = (...ids: readonly HazardId[]): boolean => hazards.some(({ id }) => ids.includes(id));
  return {
    storm: has('storm', 'storm-nearby') ? 2 : has('storm-ring') ? 1 : 0,
    grows: advisories.includes('unstable') || (advisories.includes('storm-risk') && (stars ?? 5) <= LIMITED),
    showers: has('showers'),
    wind: has('wind-low', 'wind-aloft') ? 2 : cautions.some(id => id !== 'gusts') ? 1 : 0
  };
}

const LAYERS: readonly LayerId[] = ['star-rating', 'star-rating-reason', 'wind-gust-10m', 'precip-rate', 'storm-level'];
/** Hours whose answers are kept, and how long a question waits for a finger to rest, ms. */
const MOST = 30;
const WAIT = 90;
/** undefined while the answer is on its way, null where nobody checked. */
interface RisksAt {
  readonly of: (place: LatLon) => Risks | null | undefined;
  readonly since: object;
}
type Sheet = Map<string, Risks | null>;

/** Risks for the marks of a map. Launches in one cell of the model share an answer, and one request asks for all cells not known yet. */
export function createRisks(
  api: Pick<ApiClient, 'samples'>,
  asks: Asks,
  cellOf: (build: PinnedBuild, place: LatLon) => string | null
) {
  const sheets = new Map<string, { readonly cells: Sheet; since: object }>();
  return (build: PinnedBuild, frame: string, places: readonly LatLon[]): RisksAt => {
    const layers = LAYERS.filter(layer => build.manifest.layers.includes(layer));
    const about = `${build.manifest.buildId}|${frame}`;
    if (!layers.includes('star-rating-reason')) return { of: () => null, since: build };
    let sheet = sheets.get(about);
    if (!sheet) {
      if (sheets.size >= MOST) sheets.delete(sheets.keys().next().value!);
      sheets.set(about, (sheet = { cells: new Map(), since: {} }));
    }
    const { cells } = sheet;
    const open = new Map<string, LatLon>();
    const of = (place: LatLon) => {
      const cell = cellOf(build, place);
      return cell === null ? null : cells.get(cell);
    };
    for (const place of places) {
      const cell = cellOf(build, place);
      if (cell !== null && !cells.has(cell)) open.set(cell, place);
    }
    if (!open.size) return { of, since: sheet.since };
    const own = sheet;
    const read = asks.ask(
      'risks',
      `${about}|${[...open.keys()].join(' ')}`,
      async signal => {
        const list = [...open];
        const many = Math.min(
          MAX_SAMPLE_POINTS,
          Math.max(1, Math.floor(build.manifest.descriptors.maxSampleValues / layers.length))
        );
        await Promise.all(
          Array.from({ length: Math.ceil(list.length / many) }, async (_, i) => {
            const part = list.slice(i * many, (i + 1) * many);
            const { points } = await api.samples(build, {
              points: part.map(([, { lat, lon }]) => ({ lat, lon })),
              frames: [frame],
              layers,
              signal
            });
            for (const { index, sample } of points) {
              const hour = sample.frames.find(({ id }) => id === frame);
              cells.set(part[index]![0], hour ? risksOf(assessHour(hour, build)) : null);
            }
          })
        );
        own.since = {};
        return true;
      },
      { most: MOST, wait: WAIT }
    );
    /* no answer: the marks do without, with a dashed edge */
    return read.state === 'blank' ? { of: place => of(place) ?? null, since: read } : { of, since: sheet.since };
  };
}
