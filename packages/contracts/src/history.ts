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
/** The UTC month the history began: no list reaches before it. */
export const HISTORY_FIRST_MONTH = '2026-12';
/** UTC days, ending today, that a list of kept runs covers when no month is asked: what a client from before months reads. */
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

/**
 * Counts complete kept runs from listed keys under `historyPrefix(model)`, oldest first: each needs both `.bin` and
 * `.json.gz`, a valid `buildIdTime`, and no `.withdrawn`. Pass `complete = false` for a truncated lexical listing to
 * omit any trailing run whose `.withdrawn` marker could still appear on a later page.
 */
export function historyRuns(model: ModelId) {
  const prefix = historyPrefix(model), seen = new Map<string, number>();
  let last = '';
  return {
    add(key: string) {
      if (!key.startsWith(prefix)) return;
      if (key > last) last = key;
      const name = key.slice(prefix.length), dot = name.indexOf('.'), i = dot > 0 ? ['.bin', '.json.gz', '.withdrawn'].indexOf(name.slice(dot)) : -1;
      if (i >= 0) seen.set(name.slice(0, dot), (seen.get(name.slice(0, dot)) ?? 0) | 1 << i);
    },
    runs(complete = true): { readonly buildId: string; readonly created: string }[] {
      const out: { buildId: string; created: string }[] = [];
      for (const buildId of [...seen.keys()].sort()) {
        if (seen.get(buildId) !== 3 || !complete && last < `${prefix}${buildId}.withdrawn`) continue;
        try { out.push({ buildId, created: new Date(buildIdTime(buildId)).toISOString() }); } catch {}
      }
      return out;
    }
  };
}
