import { readFileSync } from 'node:fs';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { today } from '../src/runs.ts';
import { localTime } from '../src/hours.ts';

/**
 * One argument rule on a tool's calls: every call of that tool must pass it. `optional` lets any call leave the argument out;
 * `once` needs only one call to give it, for a tool read two ways (reach's map read takes no pace); with `optional`, `once` adds nothing.
 */
export type ArgRule = [tool: string, arg: string, test: { between?: [number, number]; equals?: string | number | boolean; near?: [number, number]; prefix?: string; optional?: boolean; once?: boolean }];

export interface Case {
  readonly id: string;
  readonly persona: string;
  /** `now`, or the steps that should improve it; only splits the summary. */
  readonly from: string;
  readonly user: { readonly place: string | null; readonly lat?: number; readonly lon?: number; readonly units: 'metric' | 'us' };
  readonly question: string;
  /** What a good assistant reads: run at grading time as the judge's truth. */
  readonly reference_calls: readonly [tool: string, args: Record<string, unknown>][];
  readonly expect: { readonly must_call: readonly string[]; readonly match_reference?: Record<string, readonly string[]>; readonly must_not_call?: readonly string[]; readonly max_calls: number; readonly args?: readonly ArgRule[]; readonly clarify_ok?: string };
  /** The pilot's first local day the case can be asked on, YYYY-MM-DD: past-day cases wait for enough kept days. */
  readonly after?: string;
  readonly must: readonly string[];
  readonly should: readonly string[];
}

export interface CaseSet { readonly global_must: readonly string[]; readonly global_forbidden: readonly string[]; readonly cases: readonly Case[] }

/** A case file; each global list it leaves out (a held-out file leaves both) comes from `base`. */
export function loadCases(path: string, base?: CaseSet): CaseSet {
  const own = JSON.parse(readFileSync(path, 'utf8')) as Partial<CaseSet> & Pick<CaseSet, 'cases'>;
  if (!Array.isArray(own.cases)) throw new Error(`${path} has no cases`);
  const global_must = own.global_must ?? base?.global_must, global_forbidden = own.global_forbidden ?? base?.global_forbidden;
  if (!global_must || !global_forbidden) throw new Error(`${path} has no global items and no base set`);
  return { cases: own.cases, global_must, global_forbidden };
}

/** A case with no place is answered in UTC. */
export const zoneOf = (c: Case) => c.user.lat === undefined || c.user.lon === undefined ? 'UTC' : resolveSiteTimeZone(c.user.lat, c.user.lon).timeZone;

const WEEKDAYS = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];
const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T00:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
const weekday = (day: string) => WEEKDAYS[new Date(`${day}T00:00:00Z`).getUTCDay()]!;

/** The pilot's local calendar at `now`: {d+N}, {d-N} and {sat} (the next Saturday after today) as dates, `:weekday` as names. */
export function calendar(c: Case, now: number) {
  const zone = zoneOf(c), day = today(now, zone), toSat = (6 - new Date(`${day}T00:00:00Z`).getUTCDay() + 7) % 7 || 7;
  const token = (name: string) => name === 'sat' ? addDays(day, toSat) : addDays(day, Number(/^d([+-]\d{1,2})$/.exec(name)?.[1] ?? NaN));
  const fill = (text: string) => text.replace(/\{(d[+-]\d{1,2}|sat)(:weekday)?\}/g, (_, name: string, asWeekday?: string) => {
    const date = token(name);
    if (date.includes('NaN')) throw new Error(`unknown date token ${name} in case ${c.id}`);
    return asWeekday ? weekday(date) : date;
  });
  return { zone, day, weekday: weekday(day), time: localTime(now, zone) ?? '', fill };
}

/** Whether the case can be asked at `now`: its `after` day has come in the pilot's calendar. */
export const due = (c: Case, now: number) => !c.after || calendar(c, now).day >= c.after;

/** The case with every date token resolved at `now`. */
export function resolveCase(c: Case, now: number): Case {
  const { fill } = calendar(c, now);
  return JSON.parse(fill(JSON.stringify(c))) as Case;
}

/** What the assistant is told besides the server's instructions: where and when the pilot is, as a client app would know. */
export function userContext(c: Case, now: number): string {
  const { zone, day, weekday: name, time } = calendar(c, now);
  const where = c.user.place === null ? 'Their location is not known.' : `They are in ${c.user.place} (${c.user.lat}, ${c.user.lon}).`;
  return `${where} It is ${name} ${day}, ${time} local time (${zone}). They use ${c.user.units === 'us' ? 'US units (mph, feet)' : 'metric units'}. You have no maps or drive-time tool.`;
}
