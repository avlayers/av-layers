import { DAY_MS, HOUR_MS } from '@av/contracts/time';
import { localMs, nextDay } from '@av/client';
import { HISTORY_FIRST_MONTH } from '@av/contracts/history';
import { hourlyTail, PRODUCTS } from '@av/contracts/models';
import type { ModelId } from '@av/contracts/publication';
import { AFTERNOON, AskError, covers, type Place } from './runs.ts';
import { MAX_UPSTREAM_REQUESTS, type KeptBuild, type KeptRuns, type LaunchClient } from './upstream.ts';

/** Manifests tried for one day before it is left unread, so that a day of many short runs cannot take the call's requests from the others. */
const RUNS_TRIED = 3;
/** Past days answered in full; a longer stretch gets shorter days. What a past date alone reads. */
export const FULL_DAYS = 3;

/**
 * Whether `days` past days of `tiles` launch-file tiles each fit one call, after the `lists` requests its run lists took:
 * each day reads its own run, a manifest and its tiles, and a tool call makes at most `MAX_UPSTREAM_REQUESTS` API requests.
 * A day whose first run does not hold it tries more (`RUNS_TRIED`) from what is left, and what then does not fit is said
 * unread. Runs are kept without end, so any date back to the first kept run can be asked: this, and for `find` the time
 * its tiles take, is all that bounds one call's days.
 */
export const pastFits = (days: number, tiles: number, lists: number): boolean => lists + days * (tiles + 1) <= MAX_UPSTREAM_REQUESTS;
/** The past days that fit one call of `tiles` tiles a day. */
export const pastDaysFit = (tiles: number, lists: number): number => Math.floor((MAX_UPSTREAM_REQUESTS - lists) / (tiles + 1));
/** The most past days any call fits: one launch's tile, one model's lists of two months. The schemas' upper bound; a call says its own. */
export const PAST_DAYS = pastDaysFit(1, 2);

const back = (date: string, days: number): string => new Date(Date.parse(`${date}T00:00:00Z`) - days * DAY_MS).toISOString().slice(0, 10);

/**
 * Which kept run speaks for each past local day of one model, from the launch history (`@av/contracts/history`). A day's
 * run is the newest created by 08:00 local whose hourly frames cover 08:00-20:00, the run pilots were shown that
 * morning; else the first created after 08:00 that is hourly by 13:00 and covers the rest, and the day is partial from its
 * first hour. `issuedDaysBefore` asks instead for the newest created by 08:00 local that many days earlier that reaches the
 * day at all, hourly or as an outlook. When a list is cut short (`complete` false), a day whose issue-day 08:00 cutoff has
 * not been passed is unread (and an empty cut-short list leaves every day unread, not `not_kept`); an ordinary day also
 * needs coverage to 20:00 local before claiming `no_run`. Unread with `runs_untried`: the runs tried did not hold the day
 * and others were left, so asking again reads no more.
 */
type PastDay =
  | { readonly date: string; readonly kind: 'kept'; readonly build: KeptBuild; readonly hourlyFrom?: number }
  | { readonly date: string; readonly kind: 'not_kept' | 'no_run' | 'unread'; readonly reason?: 'runs_untried' };

interface PastDays {
  /** The first local day the model's history holds, null when it holds none or could not be read. */
  readonly keptSince: string | null;
  readonly days: readonly PastDay[];
}

const SEC_MS = 1_000;
/** The flying day a run must cover hourly to speak for it whole: 08:00 to 20:00 local, the run in hand that morning. */
export const MORNING = 8 * 60;
const EVENING = 20 * 60;
/** The first whole hour a run made at `ms` can be hourly from. */
const firstHour = (ms: number): number => Math.ceil(ms / HOUR_MS) * HOUR_MS;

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
  const morning = localMs(date, MORNING, timeZone), evening = localMs(date, EVENING, timeZone), afternoon = localMs(date, AFTERNOON, timeZone);
  const cutoff = issuedDaysBefore ? localMs(issuedDay, MORNING, timeZone) : morning;
  return { issuedDay, morning, evening, afternoon, cutoff };
}

/** Whether `history` proves every run created at or before `at` is listed (strictly past `at`'s second when cut short, as tied build IDs can cross a page boundary). */
const coversThrough = (history: HistoryList, at: number): boolean => history.complete || history.listedSec > at;

/** Whether `history` proves every run created strictly before `at` is listed. */
const coversBefore = (history: HistoryList, at: number): boolean => history.complete || history.listedSec >= at;

/** The UTC months of kept runs that can speak for `dates`: from a run whose `horizonHours` just reach the first to the day after the last. */
export function runMonths(dates: readonly string[], horizonHours: number): string[] {
  // A day more at each end: a local day starts up to 14 hours before its UTC day and ends up to 12 after.
  const first = back(dates[0]!, Math.ceil(horizonHours / 24) + 1).slice(0, 7), end = back(dates.at(-1)!, -1).slice(0, 7), months: string[] = [];
  // Never before the history began; days before it still ask its first month, which says when that was.
  const last = end < HISTORY_FIRST_MONTH ? HISTORY_FIRST_MONTH : end;
  for (let month = first < HISTORY_FIRST_MONTH ? HISTORY_FIRST_MONTH : first; month <= last; month = new Date(Date.UTC(Number(month.slice(0, 4)), Number(month.slice(5)), 1)).toISOString().slice(0, 7)) months.push(month);
  return months;
}

/** The last hour of a model's hourly map: its map end, or before it the end of its hourly prefix (`hourlyTail`). */
export const hourlyMapEnd = (product: (typeof PRODUCTS)[number]): number =>
  Math.min(product.mapEndHour ?? Math.max(...product.frameHours), hourlyTail(product.frameHours)?.[0] ?? Infinity);

/** How far a model's runs can speak for a day: its whole horizon as an early look (`issued`), its hourly map for an ordinary day. */
export const reachOf = (product: (typeof PRODUCTS)[number], issued: boolean): number => issued ? Math.max(...product.frameHours) : hourlyMapEnd(product);

/** `model`'s kept runs of `months` as one list, or null when one could not be read: the days are then unread. A month cut short ends the list there. */
export async function keptList(api: Pick<LaunchClient, 'keptRuns'>, model: string, months: readonly string[], signal: AbortSignal): Promise<KeptRuns | null> {
  const lists = await Promise.all(months.map(month => api.keptRuns(model, signal, month).catch(() => { signal.throwIfAborted(); return null; })));
  if (lists.some(list => !list)) return null;
  const cut = lists.findIndex(list => !list!.complete), read = (cut < 0 ? lists : lists.slice(0, cut + 1)) as KeptRuns[];
  const runs = new Map(read.flatMap(list => list.runs).map(run => [run.buildId, run])), first = lists.find(list => list!.first !== undefined)?.first;
  return { from: read[0]!.from, ...first === undefined ? {} : { first }, complete: cut < 0, runs: [...runs.values()].sort((a, b) => a.created < b.created ? -1 : a.created > b.created ? 1 : 0) };
}

/**
 * Whether a run made at `ms` may speak for the day: by its issue-day 08:00 when asked as issued, else by 08:00 or hourly by
 * 13:00. Auto and find count and budget for runs that can reach the evening. Only an issued point with a named model
 * may settle for the morning, subject to the manifest holding a daytime frame.
 */
const maySpeak = (ms: number, day: ReturnType<typeof dayCutoff>, horizonHours: number, issued: boolean, through = day.evening): boolean =>
  (ms <= day.cutoff || (!issued && firstHour(ms) <= day.afternoon)) && ms + horizonHours * HOUR_MS >= through;

/**
 * Local days of `dates` on which `list` proves its issue-day 08:00 cutoff is covered and has a run that may speak for it
 * (`maySpeak`). What choosing a model may count without reading a manifest.
 */
export function daysWithRuns(list: KeptRuns | null, dates: readonly string[], timeZone: string, horizonHours: number, issuedDaysBefore = 0): number {
  if (!list) return 0;
  const history = inspectList(list);
  if (!history.runs.length) return 0;
  return dates.filter(date => {
    const day = dayCutoff(date, timeZone, issuedDaysBefore);
    return coversThrough(history, day.cutoff) && history.runs.some(({ ms }) => maySpeak(ms, day, horizonHours, !!issuedDaysBefore));
  }).length;
}

/**
 * The runs of `model` for each of `dates` (local days in `timeZone`: before today, or with `issuedDaysBefore` any whose issue
 * day is), from its kept runs `list`. Only runs that may speak for the day are tried (`maySpeak`), and at most `RUNS_TRIED`
 * manifests a day: the last of them is kept for a run made during the day.
 */
export async function pastDays(api: Pick<LaunchClient, 'keptRun'>, model: string, list: KeptRuns | null, dates: readonly string[], timeZone: string, horizonHours: number, signal: AbortSignal, issuedDaysBefore: number, selection: 'asked_model' | { readonly keptSince: string | null }): Promise<PastDays> {
  if (!list) return { keptSince: null, days: dates.map(date => ({ date, kind: 'unread' })) };
  const history = inspectList(list), { runs } = history;
  // The oldest kept run, whatever months the list covers; an API that does not say lists from its first.
  const firstMs = list.first !== undefined ? Date.parse(list.first) : runs[0]?.ms;
  if (firstMs === undefined) return { keptSince: null, days: dates.map(date => ({ date, kind: history.complete ? 'not_kept' : 'unread' })) };
  const keptSince = localDay(firstMs, timeZone), builds = new Map<string, Promise<KeptBuild | null | 'unread'>>();
  const read = (buildId: string) => {
    let build = builds.get(buildId);
    if (!build) builds.set(buildId, build = api.keptRun(model, buildId, signal).catch(() => { signal.throwIfAborted(); return 'unread' as const; }));
    return build;
  };
  const historySince = selection === 'asked_model' ? keptSince : selection.keptSince ?? keptSince;
  const days = await Promise.all(dates.map(async (date): Promise<PastDay> => {
    const day = dayCutoff(date, timeZone, issuedDaysBefore), { morning, evening, cutoff } = day;
    // Asked as issued days before, the day the run was made must be kept too. Before this model's first run but not the
    // history's (`historySince`, the first of any model here), the day is kept, by another model: `no_run`.
    if (day.issuedDay < keptSince) return { date, kind: day.issuedDay < historySince ? 'not_kept' : 'no_run' };
    // An incomplete list must pass 08:00 local on the issue day before any candidate can be proved newest.
    if (!coversThrough(history, cutoff)) return { date, kind: 'unread' };
    const through = issuedDaysBefore && selection === 'asked_model' ? morning : evening;
    const able = runs.filter(run => maySpeak(run.ms, day, horizonHours, !!issuedDaysBefore, through));
    let unread = false, untried = false;
    /** The first of `candidates`, up to `most`, that `fits`. A manifest that does not fit is let go: a long call holds only the runs it reads. */
    const pick = async (candidates: readonly { buildId: string }[], most: number, fits: (build: KeptBuild) => boolean): Promise<KeptBuild | null> => {
      for (const { buildId } of candidates.slice(0, most)) {
        const build = await read(buildId);
        if (build === 'unread') unread = true; else if (build && fits(build)) return build; else builds.delete(buildId);
      }
      untried ||= candidates.length > most;
      return null;
    };
    // A run made during the day keeps the last try for itself; with none, the morning's runs have them all.
    const before = able.filter(run => run.ms <= cutoff).reverse(), during = issuedDaysBefore ? [] : able.filter(run => run.ms > morning);
    const full = issuedDaysBefore ? await pick(before, RUNS_TRIED, build => reaches(build, morning, evening)) : await pick(before, during.length ? RUNS_TRIED - 1 : RUNS_TRIED, build => hourly(build, morning, evening));
    if (full) return { date, kind: 'kept', build: full };
    if (during.length) {
      // Issued during the day: the first made after 08:00 leaves the fewest hours out, hourly from its first frame after it was made until 20:00.
      const later = await pick(during, 1, build => hourly(build, firstHour(during[0]!.ms), evening));
      if (later) return { date, kind: 'kept', build: later, hourlyFrom: firstHour(during[0]!.ms) };
    }
    if (unread || (!issuedDaysBefore && !coversBefore(history, evening))) return { date, kind: 'unread' };
    // Runs left untried are not "no run": the day is unread, and will be on every ask.
    return untried ? { date, kind: 'unread', reason: 'runs_untried' } : { date, kind: 'no_run' };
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
 * `issued_days_before` earlier. Without `days` it is `fallback` days, fewer when a past date reaches yesterday first, or one asked as issued the last day that
 * run can be made for. Refuses, with how to ask, what one call cannot answer.
 */
export function askedDates(request: { readonly date?: string | undefined; readonly days?: number | undefined; readonly issued_days_before?: number | undefined }, localToday: string, fallback: number) {
  const issuedBy = request.issued_days_before, dates = [request.date ?? localToday], endBefore = issuedBy === undefined ? localToday : back(localToday, -issuedBy);
  const wanted = request.days ?? (dates[0]! < endBefore ? Math.min(fallback, Math.round((Date.parse(endBefore) - Date.parse(dates[0]!)) / DAY_MS)) : fallback);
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
  return { dates, past };
}

/** Each model covering `place`, finest first, with its kept runs for `dates` and the days it has a run for; `requests` is what the lists took. */
export async function pastLists(api: Pick<LaunchClient, 'keptRuns'>, place: Place, dates: readonly string[], timeZone: string, issued: number, signal: AbortSignal) {
  const models = PRODUCTS.filter(product => covers(product.modelId, place)).sort((a, b) => a.nominalDxMeters - b.nominalDxMeters);
  let requests = 0;
  const rows = await Promise.all(models.map(async product => {
    const horizonHours = reachOf(product, !!issued), months = runMonths(dates, horizonHours), list = await keptList(api, product.modelId, months, signal);
    requests += months.length;
    return { model: product.modelId as ModelId, list, horizonHours, days: daysWithRuns(list, dates, timeZone, horizonHours, issued) };
  }));
  if (!rows.length) throw new AskError('No forecast model covers this place');
  // The history goes back as far as any of them does.
  const firsts = rows.flatMap(row => row.list?.first !== undefined ? [Date.parse(row.list.first)] : row.list?.runs[0] ? [Date.parse(row.list.runs[0].created)] : []);
  return { rows, requests, dayCount: dates.length, keptSince: firsts.length ? localDay(Math.min(...firsts), timeZone) : null, dates, timeZone, issued };
}

/** `lists` as they would count for the first `count` of their days: the model chosen for fewer days can differ. */
export function firstDays(lists: Awaited<ReturnType<typeof pastLists>>, count: number): Awaited<ReturnType<typeof pastLists>> {
  const dates = lists.dates.slice(0, count);
  return { ...lists, dates, dayCount: dates.length, rows: lists.rows.map(row => ({ ...row, days: daysWithRuns(row.list, dates, lists.timeZone, row.horizonHours, lists.issued) })) };
}

/**
 * One model for every past day of a call: among those covering at least 90% of the `launches` the widest-covering model
 * covers (a small domain would answer "where" for part of the circle only), the finest with a run each day, else the one
 * with the most days. A model whose list could not be read is chosen
 * only when none could: its days are then unread.
 */
export function pastModel({ rows, dayCount }: Awaited<ReturnType<typeof pastLists>>, launches: readonly Place[]) {
  const lists = rows.map(row => ({ ...row, covered: launches.filter(launch => covers(row.model, launch)).length }));
  const listed = lists.filter(row => row.list), widest = Math.max(...lists.map(row => row.covered)), from = (listed.length ? listed : lists).filter(row => row.covered >= 0.9 * widest);
  // No listed model covers enough of them (the widest could not be read): any listed one, then any at all.
  const pool = from.length ? from : listed.length ? listed : lists;
  const chosen = pool.find(row => row.days === dayCount) ?? pool.reduce((best, row) => row.days > best.days ? row : best);
  return { ...chosen, reason: !listed.length ? 'history_unread' as const : chosen.days === dayCount ? 'finest_with_every_day' as const : 'most_days' as const };
}
