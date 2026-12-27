import type { ModelId } from './publication.ts';

/**
 * The launch history: each retained production run's launch file and its build manifest, kept past the build's expiry
 * so a past day's forecast can be read. `history/v1/{model}/{buildId}.bin` is the launch file as published
 * (`@av/contracts/launch-file`), `.json.gz` the gzipped build manifest, written last; `.withdrawn` marks a run taken
 * out, which no writer copies again and no reader serves.
 */
export const historyKeys = (model: ModelId, buildId: string) => ({
  file: `history/v1/${model}/${buildId}.bin`, manifest: `history/v1/${model}/${buildId}.json.gz`, withdrawn: `history/v1/${model}/${buildId}.withdrawn`
});
export const historyPrefix = (model: ModelId): string => `history/v1/${model}/`;
/** UTC days, ending today, that a list of kept runs covers. */
export const HISTORY_LIST_DAYS = 30;

/** A build ID as publication writes it: its creation time to the second, then a UUID. */
export const safeId = (id: string): boolean => /^\d{8}T\d{6}Z-[a-f0-9-]{36}$/.test(id);

/** The time, in ms, a build ID was made. Throws for an ID publication never writes. */
export function buildIdTime(id: string): number {
  if (!safeId(id)) throw new Error('Invalid build ID');
  const m = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})Z-/.exec(id)!;
  const iso = `${m[1]}-${m[2]}-${m[3]}T${m[4]}:${m[5]}:${m[6]}.000Z`, time = Date.parse(iso);
  if (!Number.isFinite(time) || new Date(time).toISOString() !== iso) throw new Error('Invalid build ID timestamp');
  return time;
}
