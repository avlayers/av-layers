import { localMs, nextDay } from '@av/client';
import { PRODUCTS } from '@av/contracts/models';
import type { ModelId } from '@av/contracts/publication';
import { AskError, covers, type Place } from './runs.ts';
import type { KeptBuild, KeptRuns, LaunchClient } from './upstream.ts';

/** Past days a call may reach back, and read at once. */
export const PAST_DAYS = 14;
const PAST_REACH_DAYS = 21;

const back = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) - days * 86_400_000).toISOString().slice(0, 10);

/**
 * Which kept run speaks for each past local day of one model, from the launch history (`@av/contracts/history`). A day's
 * run is the newest created by 08:00 local whose hourly frames cover 08:00-20:00, the run pilots were shown that
 * morning; else the first created after 08:00 that covers the rest hourly, and the day is partial from its first hour.
 * `issuedDaysBefore` asks instead for the newest created by 08:00 local that many days earlier that reaches the day at all,
 * hourly or as an outlook. When a list is cut short (`complete` false), a day whose issue-day 08:00 cutoff has not been
 * passed is unread (and an empty cut-short list leaves every day unread, not `not_kept`); an ordinary day also needs
 * coverage to 20:00 local before claiming `no_run`.
 */
type PastDay =
  | { readonly date: string; readonly kind: 'kept'; readonly build: KeptBuild; readonly hourlyFrom?: number }
  | { readonly date: string; readonly kind: 'not_kept' | 'no_run' | 'unread' };

interface PastDays {
  /** The first local day the model's history holds, null when it holds none or could not be read. */
  readonly keptSince: string | null;
  readonly days: readonly PastDay[];
}

const HOUR_MS = 3_600_000, SEC_MS = 1_000, MORNING = 8 * 60, EVENING = 20 * 60;
/** Manifests read for one day before it counts as `no_run`. */
const RUNS_TRIED = 3;

interface ListedRun { readonly buildId: string; readonly created: string; readonly ms: number }

interface HistoryList {
  readonly complete: boolean;
  readonly runs: readonly ListedRun[];
  /** Whole-second creation time of the last listed run; Infinity when complete, -Infinity when empty and cut short. */
  readonly listedSec: number;
}

function inspectList(list: KeptRuns): HistoryList {
  const runs = list.runs
    .map(run => ({ ...run, ms: Date.parse(run.created) }))
    .filter(run => Number.isFinite(run.ms))
    .sort((a, b) => a.ms - b.ms || (a.buildId < b.buildId ? -1 : a.buildId > b.buildId ? 1 : 0));
  const last = runs.at(-1)?.ms;
  return { complete: list.complete, runs, listedSec: list.complete ? Infinity : last === undefined ? -Infinity : Math.floor(last / SEC_MS) * SEC_MS };
}

function dayCutoff(date: string, timeZone: string, issuedDaysBefore: number) {
  const issuedDay = back(date, issuedDaysBefore);
  const morning = localMs(date, MORNING, timeZone), evening = localMs(date, EVENING, timeZone);
  const cutoff = issuedDaysBefore ? localMs(issuedDay, MORNING, timeZone) : morning;
  return { issuedDay, morning, evening, cutoff };
}

/** Whether `history` proves every run created at or before `at` is listed (strictly past `at`'s second when cut short, as tied build IDs can cross a page boundary). */
const coversThrough = (history: HistoryList, at: number): boolean => history.complete || history.listedSec > at;

/** Whether `history` proves every run created strictly before `at` is listed. */
const coversBefore = (history: HistoryList, at: number): boolean => history.complete || history.listedSec >= at;

/** `model`'s kept runs, or null when they could not be read: the days are then unread. */
export const keptList = (api: Pick<LaunchClient, 'keptRuns'>, model: string, signal: AbortSignal): Promise<KeptRuns | null> =>
  api.keptRuns(model, signal).catch(() => { signal.throwIfAborted(); return null; });

/**
 * Local days of `dates` on which `list` proves its issue-day 08:00 cutoff is covered and has a run that may speak for it:
 * made before 20:00 and at most two days before, or with `issuedDaysBefore`, made by 08:00 that many days before and at most
 * two days earlier; and whose `horizonHours` reach the day's evening. What choosing a model may count without reading a manifest.
 */
export function daysWithRuns(list: KeptRuns | null, dates: readonly string[], timeZone: string, horizonHours: number, issuedDaysBefore = 0): number {
  if (!list) return 0;
  const history = inspectList(list);
  if (!history.runs.length) return 0;
  return dates.filter(date => {
    const { issuedDay, evening, cutoff } = dayCutoff(date, timeZone, issuedDaysBefore);
    if (!coversThrough(history, cutoff)) return false;
    const from = localMs(back(issuedDay, 2), 0, timeZone);
    return history.runs.some(({ ms }) => ms >= from && (issuedDaysBefore ? ms <= cutoff : ms < evening) && ms + horizonHours * HOUR_MS >= evening);
  }).length;
}

/** The runs of `model` for each of `dates` (local days in `timeZone`: before today, or with `issuedDaysBefore` any whose issue day is), from its kept runs `list`. Reads at most `RUNS_TRIED` manifests a day, each once. */
export async function pastDays(api: Pick<LaunchClient, 'keptRun'>, model: string, list: KeptRuns | null, dates: readonly string[], timeZone: string, signal: AbortSignal, issuedDaysBefore = 0): Promise<PastDays> {
  if (!list) return { keptSince: null, days: dates.map(date => ({ date, kind: 'unread' })) };
  const history = inspectList(list), { runs } = history;
  if (!runs.length) return { keptSince: null, days: dates.map(date => ({ date, kind: history.complete ? 'not_kept' : 'unread' })) };
  const keptSince = localDay(runs[0]!.ms, timeZone), builds = new Map<string, Promise<KeptBuild | null | 'unread'>>();
  const read = (buildId: string) => {
    let build = builds.get(buildId);
    if (!build) builds.set(buildId, build = api.keptRun(model, buildId, signal).catch(() => { signal.throwIfAborted(); return 'unread' as const; }));
    return build;
  };
  const days = await Promise.all(dates.map(async (date): Promise<PastDay> => {
    const { issuedDay, morning, evening, cutoff } = dayCutoff(date, timeZone, issuedDaysBefore);
    // Asked as issued days before, the day the run was made must be kept too.
    if (issuedDay < keptSince) return { date, kind: 'not_kept' };
    // An incomplete list must pass 08:00 local on the issue day before any candidate can be proved newest.
    if (!coversThrough(history, cutoff)) return { date, kind: 'unread' };
    const tried = { count: 0, unread: false }, newest = (until: number) => runs.filter(run => run.ms <= until).reverse();
    const pick = async (candidates: readonly { buildId: string }[], fits: (build: KeptBuild) => boolean): Promise<KeptBuild | null> => {
      for (const { buildId } of candidates) {
        if (tried.count >= RUNS_TRIED) return null;
        tried.count++;
        const build = await read(buildId);
        if (build === 'unread') { tried.unread = true; continue; }
        if (build && fits(build)) return build;
      }
      return null;
    };
    const full = await pick(newest(cutoff), issuedDaysBefore ? build => reaches(build, morning, evening) : build => hourly(build, morning, evening));
    if (full) return { date, kind: 'kept', build: full };
    if (!issuedDaysBefore) {
      // Issued during the day: the first made after 08:00 leaves the fewest hours out, hourly from its first frame after it was made until 20:00.
      for (const run of runs.filter(item => item.ms > morning && item.ms < evening)) {
        if (tried.count >= RUNS_TRIED) break;
        const from = Math.ceil(run.ms / HOUR_MS) * HOUR_MS, later = await pick([run], build => hourly(build, from, evening));
        if (later) return { date, kind: 'kept', build: later, hourlyFrom: from };
      }
    }
    return { date, kind: tried.unread || (!issuedDaysBefore && !coversBefore(history, evening)) ? 'unread' : 'no_run' };
  }));
  return { keptSince, days };
}

/** Whether the build has a frame between `from` and `until`, hourly or not. */
function reaches({ manifest }: KeptBuild, from: number, until: number): boolean {
  return manifest.frames.some(frame => { const at = Date.parse(frame.validTime); return at >= from && at <= until; });
}

/** Whether every hour from `from` to `until` is one of the build's hourly map frames. */
function hourly({ manifest }: KeptBuild, from: number, until: number): boolean {
  const mapped = new Set(manifest.frames.slice(0, manifest.mapFrameCount ?? manifest.frames.length).map(frame => Date.parse(frame.validTime)));
  // Frames fall on whole UTC hours; a zone with a half- or quarter-hour offset starts its local 08:00 between them.
  for (let at = Math.ceil(from / HOUR_MS) * HOUR_MS; at <= until; at += HOUR_MS) if (!mapped.has(at)) return false;
  return true;
}

const localDay = (ms: number, timeZone: string): string => new Intl.DateTimeFormat('en-CA', { timeZone, year: 'numeric', month: '2-digit', day: '2-digit' }).format(ms);

/**
 * The local days a call asks, and whether they are read from kept runs: days before today, or any day asked as issued
 * `issued_days_before` earlier. Without `days`, a past date stops at yesterday, and one asked as issued at the last day that
 * run can be made for; otherwise `days` defaults to `fallback`. Refuses, with how to ask, what one call cannot answer.
 */
export function askedDates(request: { readonly date?: string | undefined; readonly days?: number | undefined; readonly issued_days_before?: number | undefined }, localToday: string, fallback: number) {
  const issuedBy = request.issued_days_before, dates = [request.date ?? localToday], endBefore = issuedBy === undefined ? localToday : back(localToday, -issuedBy);
  const wanted = request.days ?? (dates[0]! < endBefore ? Math.min(3, Math.round((Date.parse(endBefore) - Date.parse(dates[0]!)) / 86_400_000)) : fallback);
  while (dates.length < wanted) dates.push(nextDay(dates.at(-1)!));
  const past = issuedBy !== undefined || dates[0]! < localToday;
  if (issuedBy !== undefined && back(dates.at(-1)!, issuedBy) >= localToday) {
    throw new AskError(`The run issued ${issuedBy} days before ${dates.at(-1)} is not kept yet: ask dates up to ${back(localToday, 1 - issuedBy)}, or without issued_days_before for the latest forecast`);
  }
  if (issuedBy === undefined && past && dates.at(-1)! >= localToday) {
    const before = dates.filter(date => date < localToday).length;
    throw new AskError(`Past and coming days take two calls: date ${dates[0]}, days ${before}, then date ${localToday}, days ${Math.min(dates.length - before, 7)}`);
  }
  if (!past && (request.days ?? 0) > 7) throw new AskError('Up to 7 coming days: days over 7 reach only past days');
  if (past && dates[0]! < back(localToday, PAST_REACH_DAYS)) throw new AskError(`Past days reach back ${PAST_REACH_DAYS} days there, to ${back(localToday, PAST_REACH_DAYS)}`);
  return { dates, past };
}

/**
 * One model for every past day of a call: among those covering at least 90% of the `launches` the widest-covering model
 * covers (a small domain would answer "where" for part of the circle only), the finest with a run each day, else the one
 * with the most days. A model whose list could not be read is chosen only when none could: its days are then unread.
 */
export async function pastModel(api: Pick<LaunchClient, 'keptRuns'>, place: Place, launches: readonly Place[], dates: readonly string[], timeZone: string, issued: number, signal: AbortSignal) {
  const models = PRODUCTS.filter(product => covers(product.modelId, place)).sort((a, b) => a.nominalDxMeters - b.nominalDxMeters);
  const lists = await Promise.all(models.map(async product => {
    const list = await keptList(api, product.modelId, signal);
    return { model: product.modelId as ModelId, list, days: daysWithRuns(list, dates, timeZone, Math.max(...product.frameHours), issued), covered: launches.filter(launch => covers(product.modelId, launch)).length };
  }));
  const listed = lists.filter(row => row.list), widest = Math.max(...lists.map(row => row.covered)), from = (listed.length ? listed : lists).filter(row => row.covered >= 0.9 * widest);
  const chosen = from.find(row => row.days === dates.length) ?? from.reduce<(typeof lists)[number] | undefined>((best, row) => !best || row.days > best.days ? row : best, undefined);
  if (!chosen) throw new AskError('No forecast model covers this place');
  return { ...chosen, reason: !listed.length ? 'history_unread' : chosen.days === dates.length ? 'finest_with_every_day' : 'most_days' };
}
