import { HOUR_MS as HOUR } from '@av/contracts/time';
import { KPH_PER_MPS } from '@av/contracts/units';
import { circularSpreadDeg, SPLIT, type ModelCore } from '@av/client';
import type { ModelId } from '@av/contracts/publication';
import { NO_STARS } from './hours.ts';

/** One judged hour of one model, as `compare` weighs it. */
export interface CompareHour {
  readonly ms: number;
  readonly local: string;
  /** Daylight, as the reference run's place sees it. */
  readonly daylight: boolean;
  /** The hour counts towards a window (no reason left once dropped wind reasons are gone); false once any checked reason keeps it out; null: only unchecked ones do. */
  readonly window: boolean | null;
  /** Hazard and storm-risk ids; wind ones apart, as a wind-unchecked model's never split. */
  readonly hazards: readonly string[];
  readonly windHazards: readonly string[];
  readonly stars: number | null;
  readonly visibilityM: number | null;
  /** Window-compensated gust, km/h; the raw gust and the run's own gust hazard limit, which the app tests it against. */
  readonly gustKmh: number | null;
  readonly gustRawKmh: number | null;
  readonly gustLimitKmh: number;
  readonly wind10m: { readonly kmh: number; readonly fromDeg: number } | null;
  readonly windBl: { readonly kmh: number; readonly fromDeg: number } | null;
  readonly liftTopMslM: number | null;
  readonly noLift: boolean;
  /** Why the hour has no window: `judgeHour`'s first reason left, or null. */
  readonly out: string | null;
}

/** One model's run at the place on one day. */
export interface CompareModel {
  readonly model: ModelId;
  readonly core: ModelCore;
  readonly gridKm: number;
  /** Late by its own cadence: vetoes, never makes agreement. */
  readonly stale: boolean;
  /** Its ground stands within `MAX_WIND_HEIGHT_ERROR_M` of the reference height. */
  readonly windChecked: boolean;
  /** The run's last frame; hours past it are beyond the run. */
  readonly lastMs: number;
  readonly hours: ReadonlyMap<number, CompareHour>;
}

type Agreement = 'agree_window' | 'agree_no_window' | 'split' | 'one_core' | 'not_judged';
type NotJudged = 'reference_unread' | 'no_daylight_left' | 'some_models_have_windows' | 'core_unread' | 'core_stale' | 'after_window_unchecked' | 'unchecked_hours' | 'under_3_shared_hours' | 'wind_one_core' | 'launch_height_unknown';
interface Differ { readonly what: 'window' | 'hazard' | 'stars' | 'gust' | 'wind_direction' | 'lift_top'; readonly level?: '10m' | 'bl'; readonly low: number | string | null; readonly high: number | string | null; readonly models_low: readonly ModelId[]; readonly models_high: readonly ModelId[]; readonly hours: readonly string[] }

// MCP agreement and run trend (#1576). Model-to-model spread lives in SPLIT.
const MIN_CORES = 2, MIN_SHARED_HOURS = 3, MIN_WINDOW_HOURS = 2;
const TREND = { changeHours: 2, changeShare: 0.25, overlapShare: 0.75, changeStars: 1 } as const;
const AFTER = 3 * HOUR;
const mps = (kmh: number | null) => kmh === null ? null : Math.round(kmh / (KPH_PER_MPS / 10)) / 10;
type Status = 'held' | 'beyond' | 'missing';
const status = (model: CompareModel, ms: number): Status => model.hours.has(ms) ? 'held' : ms > model.lastMs ? 'beyond' : 'missing';
const checked = (model: CompareModel, ms: number) => model.hours.get(ms)?.window != null;
/** A model's window hours on `hours`: a wind-unchecked model's are kept apart by the caller. */
const windowHours = (model: CompareModel, hours: readonly number[]) => new Set(hours.filter(ms => model.hours.get(ms)?.window === true));
/** Consecutive hours, as runs. */
const spans = (list: readonly number[]) => { const out: number[][] = []; for (const ms of list) { const last = out.at(-1); if (last && ms - last.at(-1)! === HOUR) last.push(ms); else out.push([ms]); } return out; };
const range = (from: number, to: number) => { const list: number[] = []; for (let ms = from; ms <= to; ms += HOUR) list.push(ms); return list; };

/** At `ms`, whether a core votes, or what stops it: a finer member missing or late. A core with nothing held is `unread`: it only does not vote. */
function coreVote(members: readonly CompareModel[], ms: number): 'votes' | 'none' | 'unread' | 'core_unread' | 'core_stale' {
  const held = members.filter(model => !model.stale && status(model, ms) === 'held');
  if (!held.length) return members.some(model => model.stale && status(model, ms) === 'held') ? 'core_stale' : members.some(model => status(model, ms) === 'missing') ? 'unread' : 'none';
  const finest = Math.min(...held.map(model => model.gridKm)), finer = members.filter(model => model.gridKm < finest);
  if (finer.some(model => status(model, ms) === 'missing')) return 'core_unread';
  if (finer.some(model => model.stale && status(model, ms) === 'held')) return 'core_stale';
  return 'votes';
}

/** Two window sets split when one has a window the other lacks or they overlap under 2 h of what they share; a wind-unchecked model's window, which leaves wind out, never splits. */
function windowsSplit(a: CompareModel, aHours: ReadonlySet<number>, b: CompareModel, bHours: ReadonlySet<number>): boolean {
  const both = [...aHours].filter(ms => bHours.has(ms)).length;
  if (both >= MIN_WINDOW_HOURS) return false;
  if (aHours.size && !bHours.size) return a.windChecked;
  if (bHours.size && !aHours.size) return b.windChecked;
  // Both have one: too little shared, unless the hours compared hold no more of either.
  return aHours.size > 0 && bHours.size > 0 && a.windChecked && b.windChecked && both < Math.min(aHours.size, bHours.size);
}

interface Input {
  /** Hourly valid times of the day left to judge (daylight, then up to 3 h after sunset), in order. */
  readonly hours: readonly number[];
  /** Remaining daylight hours of the day, computed independently of which models answered. */
  readonly daylightHours?: readonly number[];
  /** The reference daylight hours a no-window agreement must cover: to the earlier of 18:00 and sunset. */
  readonly coverTo: number;
  readonly reference: ModelId;
  readonly models: readonly CompareModel[];
  readonly soaring: boolean;
  /** No launch height and no fine model read: wind is judged at no known height. */
  readonly heightUnknown: boolean;
  /** The reference was read and the day's daylight is past by the clock. */
  readonly over?: boolean;
  /** Local HH:MM formatter for hours no model holds. */
  readonly label?: (ms: number) => string;
}

/** The agreement between independent cores over one day: verdict, why, the agreed and differing hours. */
export function agreement({ hours, daylightHours, coverTo, reference, models, soaring, heightUnknown, over, label }: Input) {
  const local = (ms: number) => models.find(model => model.hours.has(ms))?.hours.get(ms)?.local ?? label?.(ms) ?? new Date(ms).toISOString().slice(11, 16);
  const refModel = models.find(model => model.model === reference);
  const cores = new Map<ModelCore, CompareModel[]>();
  for (const model of models) cores.set(model.core, [...cores.get(model.core) ?? [], model]);
  const coreList = [...cores.keys()];
  const daylight = daylightHours ? [...new Set(daylightHours)].sort((a, b) => a - b) : hours.filter(ms => models.some(model => model.hours.get(ms)?.daylight));
  const daylightSet = new Set(daylight);
  const allHours = daylightHours ? [...new Set([...hours, ...daylight])].sort((a, b) => a - b) : hours;
  const votes = new Map([...cores].map(([core, members]) => [core, new Map(allHours.map(ms => [ms, coreVote(members, ms)]))]));
  const voting = (ms: number) => coreList.filter(core => votes.get(core)!.get(ms) === 'votes');
  const shared = daylight.filter(ms => voting(ms).length >= MIN_CORES);
  const holders = (ms: number) => models.filter(model => !model.stale && status(model, ms) === 'held');
  const checkedShared = shared.filter(ms => holders(ms).every(model => checked(model, ms)));
  const windCounts = (ms: number) => voting(ms).filter(core => cores.get(core)!.some(model => model.windChecked && !model.stale && status(model, ms) === 'held')).length >= MIN_CORES;
  const base = { cores: Object.fromEntries([...cores].map(([core, members]) => [core, members.map(model => model.model)])), shared_hours: shared.map(local) };
  const notJudged = (reason: NotJudged, unchecked?: readonly number[]) => ({ ...base, verdict: 'not_judged' as Agreement, reason, agreed_hours: [] as string[], differ: [] as Differ[],
    ...reason === 'unchecked_hours' ? { unchecked_hours: (unchecked ?? shared.filter(ms => !checkedShared.includes(ms))).map(local) } : {} });
  if (over) return notJudged('no_daylight_left');
  if (!refModel || !allHours.some(ms => refModel.hours.has(ms))) return notJudged('reference_unread');
  if (!daylight.length) return notJudged('no_daylight_left');
  if (!daylight.some(ms => refModel.hours.has(ms))) return notJudged('reference_unread');
  if (!shared.length) {
    // Two cores exist but one is stopped: that, not a lone core, is why nothing is judged.
    const stopped = (reason: 'core_unread' | 'core_stale') => cores.size >= MIN_CORES && daylight.some(ms => [...votes.values()].some(row => row.get(ms) === reason || reason === 'core_unread' && row.get(ms) === 'unread'));
    for (const reason of ['core_unread', 'core_stale'] as const) if (stopped(reason)) return notJudged(reason);
    return { ...base, verdict: 'one_core' as Agreement, reason: null, agreed_hours: [], differ: [] };
  }

  // Windows: members of a core, and cores against each other, on the hours both hold and checked.
  const differ: Differ[] = [];
  const pairs: [CompareModel, CompareModel][] = [];
  for (let i = 0; i < models.length; i++) for (let j = i + 1; j < models.length; j++) pairs.push([models[i]!, models[j]!]);
  for (const [a, b] of pairs) {
    if (a.stale || b.stale) continue;
    const common = checkedShared.filter(ms => a.hours.has(ms) && b.hours.has(ms) && checked(a, ms) && checked(b, ms));
    if (common.length < MIN_WINDOW_HOURS) continue;
    const aw = windowHours(a, common), bw = windowHours(b, common);
    if (windowsSplit(a, aw, b, bw)) {
      const [low, high] = aw.size <= bw.size ? [a, b] : [b, a];
      differ.push({ what: 'window', low: Math.min(aw.size, bw.size), high: Math.max(aw.size, bw.size), models_low: [low.model], models_high: [high.model], hours: [...new Set([...aw, ...bw])].sort((x, y) => x - y).map(local) });
    }
  }
  // The window every voting core shares, on checked shared hours: the agreed hours if they hold.
  // An unchecked hour stays inside the span, so the checks below see it.
  // A hazard any model fires that its wind may speak for ends the agreed hours: storm-risk is no veto of a soaring window by itself.
  const fires = (model: CompareModel, ms: number) => { const hour = model.hours.get(ms); return hour ? [...hour.hazards, ...model.windChecked ? hour.windHazards : []] : []; };
  const coreWindow = (core: ModelCore, ms: number) => cores.get(core)!.filter(model => !model.stale && model.hours.has(ms)).every(model => model.hours.get(ms)!.window !== false);
  const agreedAt = shared.filter(ms => voting(ms).every(core => coreWindow(core, ms)) && holders(ms).some(model => model.hours.get(ms)!.window === true) && holders(ms).every(model => !fires(model, ms).length));
  const span = spans(agreedAt).filter(run => run.length >= MIN_WINDOW_HOURS).sort((a, b) => b.length - a.length)[0] ?? [];
  const windowOrRef = span.length ? span : [...windowHours(refModel, daylight)];
  const watch = windowOrRef.length ? range(windowOrRef[0]!, windowOrRef.at(-1)! + AFTER).filter(ms => allHours.includes(ms)) : [];
  // Hazards are looked for over every fresh model's window too, so one just before the agreed hours is seen.
  const opened = [...windowOrRef, ...daylight.filter(ms => holders(ms).some(model => model.hours.get(ms)!.window === true))];
  const guard = opened.length ? range(Math.min(...opened), Math.max(...opened) + AFTER).filter(ms => allHours.includes(ms)) : [];

  // Hazards one model fires at an hour that an eligible holder of that hour lacks; a wind-unchecked model's wind hazards never split.
  const sharedHazards = new Map<string, { ms: number; cores: ModelCore[] }[]>();
  const splits = new Map<string, { id: string; low: ModelId[]; high: ModelId[]; at: number[] }>();
  for (const ms of guard) {
    const here = holders(ms), at = new Map<string, { with: CompareModel[]; windy: boolean }>();
    for (const model of here) {
      const hour = model.hours.get(ms)!;
      for (const [list, windy] of [[hour.hazards, false], [model.windChecked ? hour.windHazards : [], true]] as const) {
        for (const id of list) {
          const row = at.get(id) ?? { with: [], windy };
          if (!windy) row.windy = false;
          if (!row.with.includes(model)) row.with.push(model);
          at.set(id, row);
        }
      }
    }
    for (const [id, row] of at) {
      // A wind-unchecked model neither fires a wind hazard nor lacks one.
      const without = here.filter(model => !row.with.includes(model) && (model.windChecked || !row.windy));
      if (without.length) {
        const low = without.map(model => model.model), high = row.with.map(model => model.model);
        const key = `${id}\0${low.join()}\0${high.join()}`, group = splits.get(key) ?? { id, low, high, at: [] };
        group.at.push(ms); splits.set(key, group);
      } else {
        const list = sharedHazards.get(id) ?? [];
        list.push({ ms, cores: coreList.filter(core => row.with.some(model => model.core === core)) });
        sharedHazards.set(id, list);
      }
    }
  }
  for (const { id, low, high, at } of splits.values()) differ.push({ what: 'hazard', low: null, high: id, models_low: low, models_high: high, hours: at.map(local) });
  const inWindow = windowOrRef.filter(ms => shared.includes(ms)), around = watch.filter(ms => shared.includes(ms));
  const spread = (what: Differ['what'], pick: (hour: CompareHour, model: CompareModel) => number | null, limit: number, at = inWindow, show: (value: number) => number | null = value => value) => {
    const values = models.flatMap(model => { const read = at.flatMap(ms => { const hour = model.hours.get(ms); const value = hour && !model.stale ? pick(hour, model) : null; return value === null ? [] : [value]; }); return read.length ? [{ model: model.model, value: Math.max(...read) }] : []; });
    if (values.length < 2) return;
    const lo = Math.min(...values.map(row => row.value)), hi = Math.max(...values.map(row => row.value));
    if (hi - lo >= limit) differ.push({ what, low: show(lo), high: show(hi), models_low: values.filter(row => row.value === lo).map(row => row.model), models_high: values.filter(row => row.value === hi).map(row => row.model), hours: at.map(local) });
  };
  if (soaring) spread('stars', hour => hour.stars, SPLIT.stars);
  spread('gust', (hour, model) => model.windChecked ? hour.gustKmh : null, SPLIT.gustKmh, inWindow, mps);
  const straddle = models.filter(model => model.windChecked && !model.stale).map(model => ({ model: model.model, over: inWindow.some(ms => { const hour = model.hours.get(ms); return !!hour && (hour.gustRawKmh !== null && hour.gustRawKmh >= hour.gustLimitKmh || hour.windHazards.includes('gusts')); }), read: inWindow.some(ms => model.hours.get(ms)?.gustRawKmh != null) })).filter(row => row.read);
  if (straddle.some(row => row.over) && straddle.some(row => !row.over) && !differ.some(row => row.what === 'gust')) {
    differ.push({ what: 'gust', low: 'under_hazard_limit', high: 'over_hazard_limit', models_low: straddle.filter(row => !row.over).map(row => row.model), models_high: straddle.filter(row => row.over).map(row => row.model), hours: inWindow.map(local) });
  }
  // Directions and lift tops over the window and 3 h after, wind-unchecked models apart: at the first hour they split, the two sides.
  for (const level of ['10m', 'bl'] as const) {
    const dirs = (ms: number) => models.flatMap(model => { const wind = model.windChecked && !model.stale ? (level === '10m' ? model.hours.get(ms)?.wind10m : model.hours.get(ms)?.windBl) : null; return wind && wind.kmh >= SPLIT.calmWindKmh ? [{ model: model.model, deg: Math.round(wind.fromDeg) }] : []; });
    const at = around.filter(ms => (circularSpreadDeg(dirs(ms).map(row => row.deg)) ?? 0) >= SPLIT.directionDeg);
    if (!at.length) continue;
    const first = dirs(at[0]!), apart = (x: number, y: number) => circularSpreadDeg([x, y]) ?? 0;
    const [a, b] = first.flatMap(x => first.map(y => [x, y] as const)).sort((p, q) => apart(q[0].deg, q[1].deg) - apart(p[0].deg, p[1].deg))[0]!;
    const side = first.filter(row => apart(row.deg, a.deg) <= apart(row.deg, b.deg)), other = first.filter(row => !side.includes(row));
    differ.push({ what: 'wind_direction', level, low: a.deg, high: b.deg, models_low: side.map(row => row.model), models_high: other.map(row => row.model), hours: at.map(local) });
  }
  spread('lift_top', (hour, model) => !model.windChecked ? null : hour.noLift ? 0 : hour.liftTopMslM, SPLIT.liftTopM, around);
  if (differ.length) return { ...base, verdict: 'split' as Agreement, reason: null, agreed_hours: [], differ };

  // What would stop an agreement on the hours it needs, in order.
  const cover = daylight.filter(ms => ms <= coverTo);
  const needed = span.length ? watch : cover.length ? cover : daylight;
  for (const reason of ['core_unread', 'core_stale'] as const) if (needed.some(ms => [...votes.values()].some(row => row.get(ms) === reason))) return notJudged(reason);
  // A late run never makes agreement, but its hazard still stops one.
  if (guard.some(ms => models.some(model => model.stale && fires(model, ms).length))) return notJudged('core_stale');
  if (span.length) {
    if (shared.length < MIN_SHARED_HOURS) return notJudged('under_3_shared_hours');
    const after = watch.filter(ms => ms > span.at(-1)! && daylightSet.has(ms));
    if (after.some(ms => voting(ms).length < MIN_CORES)) return notJudged('after_window_unchecked');
    const unchecked = [...span, ...after].filter(ms => !checkedShared.includes(ms));
    if (unchecked.length) return notJudged('unchecked_hours', unchecked);
    if (heightUnknown) return notJudged('launch_height_unknown');
    // A far-ground model's wind hazard never splits, yet still stops a window agreement.
    if (!span.every(windCounts) || watch.some(ms => holders(ms).some(model => !model.windChecked && model.hours.get(ms)!.windHazards.length))) return notJudged('wind_one_core');
    // No eligible holder of those hours lacks it, so no split: the agreed hours stop short of it, and the answer names the families that show it.
    const shared_hazards = Object.fromEntries([...sharedHazards].map(([id, rows]) => {
      const allCores = coreList.filter(core => rows.some(row => row.cores.includes(core)));
      const byHour = rows.some(row => row.cores.length !== allCores.length)
        ? { cores_by_hour: Object.fromEntries(rows.map(row => [local(row.ms), row.cores])) as Record<string, ModelCore[]> }
        : {};
      return [id, { hours: rows.map(row => local(row.ms)), cores: allCores, ...byHour }] as const;
    }));
    const best = models.flatMap(model => { const stars = span.flatMap(ms => model.stale ? [] : model.hours.get(ms)?.stars ?? []); return stars.length ? [Math.max(...stars)] : []; });
    const agreeing = coreList.filter(core => span.some(ms => voting(ms).includes(core)));
    return { ...base, verdict: 'agree_window' as Agreement, reason: null, agreed_hours: span.map(local), agreeing_cores: agreeing, differ, stars_range: best.length ? [Math.min(...best), Math.max(...best)] : null, ...Object.keys(shared_hazards).length ? { shared_hazards } : {} };
  }
  if (checkedShared.length < MIN_SHARED_HOURS) return notJudged(shared.length < MIN_SHARED_HOURS ? 'under_3_shared_hours' : 'unchecked_hours');
  const missing = needed.filter(ms => !checkedShared.includes(ms));
  if (missing.length) return notJudged('unchecked_hours', missing);
  const washed = (ms: number) => voting(ms).filter(core => cores.get(core)!.some(model => !model.stale && (model.hours.get(ms)?.hazards.length ?? 0) > 0)).length >= MIN_CORES;
  if (!needed.every(ms => windCounts(ms) || washed(ms))) return notJudged(heightUnknown ? 'launch_height_unknown' : 'wind_one_core');
  // Windows too short or apart to split or agree on, or a far-ground model's on lift alone, anywhere in remaining daylight: still windows, so no agreement that there is none.
  if (daylight.some(ms => holders(ms).some(model => model.hours.get(ms)!.window === true))) return notJudged('some_models_have_windows');
  const agreeing = coreList.filter(core => needed.some(ms => voting(ms).includes(core)));
  if (!needed.length || agreeing.length < MIN_CORES) return notJudged('unchecked_hours');
  return { ...base, verdict: 'agree_no_window' as Agreement, reason: null, agreed_hours: [], agreeing_cores: agreeing, differ };
}

type Trend = 'steady' | 'better' | 'worse' | 'shifting' | 'not_compared';
type TrendReason = 'fewer_than_2_runs' | 'runs_cover_part_of_day' | 'under_3_common_hours' | 'rated_differently' | 'budget' | 'reference_unread' | 'runs_unread' | 'since_run_unread' | 'since_run_other_model' | 'since_run_gone' | 'since_run_rated_differently' | 'since_run_is_newest';
export interface TrendRun { readonly run: string; readonly cycleMs: number; readonly hours: ReadonlyMap<number, CompareHour> }
interface Change { readonly what: 'window' | 'no_window_reason' | 'hazard' | 'stars' | 'gust' | 'wind_direction'; readonly was: unknown; readonly now: unknown; readonly was_hours?: readonly string[]; readonly hours: readonly string[]; readonly from_run?: string; readonly to_run?: string }

/** A run's day in the figures a trend compares. */
function figures(run: TrendRun, hours: readonly number[], soaring: boolean) {
  const held = hours.map(ms => run.hours.get(ms)!), open = held.filter(hour => hour.window);
  const hazards = new Map<string, number[]>();
  for (const hour of held) for (const id of [...hour.hazards, ...hour.windHazards]) hazards.set(id, [...hazards.get(id) ?? [], hour.ms]);
  const stars = soaring ? (open.length ? open : held).flatMap(hour => hour.stars ?? []) : [], gusts = held.flatMap(hour => hour.gustKmh ?? []);
  const middle = open[Math.floor(open.length / 2)]?.wind10m ?? null;
  const reasons = new Map<string, number>();
  for (const hour of held) if (hour.out && hour.out !== 'unchecked' && hour.out !== NO_STARS) reasons.set(hour.out, (reasons.get(hour.out) ?? 0) + 1);
  return { window: new Set(open.map(hour => hour.ms)), local: (ms: number) => run.hours.get(ms)?.local ?? '', stars: stars.length ? Math.max(...stars) : null, gust: gusts.length ? Math.max(...gusts) : null,
    hazards, direction: middle && middle.kmh >= SPLIT.calmWindKmh ? middle.fromDeg : null, reason: [...reasons].sort((a, b) => b[1] - a[1])[0]?.[0] ?? null };
}
type Figures = ReturnType<typeof figures>;
const overlap = (a: Figures, b: Figures) => [...a.window].filter(ms => b.window.has(ms)).length;
function durationChanged(a: Figures, b: Figures): boolean {
  const delta = Math.abs(a.window.size - b.window.size), longer = Math.max(a.window.size, b.window.size);
  return delta >= TREND.changeHours || (longer > 0 && delta / longer >= TREND.changeShare);
}
function enoughOverlap(a: Figures, b: Figures): boolean {
  const hours = overlap(a, b);
  return hours >= MIN_WINDOW_HOURS && hours >= TREND.overlapShare * Math.max(a.window.size, b.window.size);
}
/** The same hazard hours, each within 1 h. */
const sameTiming = (at: readonly number[], other: readonly number[]) => at.every(ms => other.some(o => Math.abs(o - ms) <= HOUR)) && other.every(ms => at.some(o => Math.abs(o - ms) <= HOUR));
const sameHazards = (a: Figures, b: Figures) => a.hazards.size === b.hazards.size && [...a.hazards].every(([id, at]) => { const other = b.hazards.get(id); return !!other && sameTiming(at, other); });

/**
 * How the reference model's runs moved for one day, newest first. Every compared run holds and checked `cover`
 * (daylight not yet past to the earlier of 18:00 and sunset, `after` adds 3 h past the newest window); an older run
 * that does not is skipped, a newest (or `since_run`) one that does leaves it uncompared.
 */
export function trend(runs: readonly TrendRun[], cover: readonly number[], sinceRun: boolean, soaring: boolean) {
  const complete = (run: TrendRun, hours: readonly number[]) => hours.every(ms => run.hours.get(ms)?.window != null);
  const newest = runs[0];
  const none = (reason: TrendReason) => ({ verdict: 'not_compared' as Trend, reason, changes: [] as Change[], runs: [] as ReturnType<typeof row>[], span_hours: null as number | null });
  const row = (run: TrendRun, f: Figures) => ({ run: run.run, cycle_utc: new Date(run.cycleMs).toISOString(), windows: spans([...f.window].sort((a, b) => a - b)).map(run => ({ from: f.local(run[0]!), to: f.local(run.at(-1)!) })),
    best_stars: f.stars, hazard_hours: Object.fromEntries([...f.hazards].map(([id, at]) => [id, at.map(f.local)])), max_gust_mps: mps(f.gust) });
  if (!newest) return none('fewer_than_2_runs');
  if (cover.length < MIN_SHARED_HOURS) return none('under_3_common_hours');
  const newestWindow = [...newest.hours.values()].filter(hour => hour.window && cover.includes(hour.ms)).map(hour => hour.ms);
  const span = newestWindow.length ? [...new Set([...cover, ...range(Math.max(...newestWindow), Math.max(...newestWindow) + AFTER).filter(ms => newest.hours.get(ms)?.daylight)])].sort((a, b) => a - b) : cover;
  if (!complete(newest, span) || (sinceRun && runs[1] && !complete(runs[1], span))) return none('runs_cover_part_of_day');
  const kept = [newest, ...runs.slice(1).filter(run => complete(run, span))];
  if (kept.length < 2) return none(sinceRun ? 'runs_cover_part_of_day' : 'fewer_than_2_runs');
  // Stars are a soaring measure: a calm-air day is not better for stronger thermals.
  const all = kept.map(run => figures(run, span, soaring)), now = all[0]!, was = all.at(-1)!;
  const newHazards = [...now.hazards.keys()].filter(id => !was.hazards.has(id)), goneHazards = [...was.hazards.keys()].filter(id => !now.hazards.has(id));
  const grow = now.window.size - was.window.size, moved = durationChanged(was, now);
  // Every rule steady checks, between two runs, so a trend that is not steady always says what moved.
  const diff = (a: Figures, b: Figures, at: { readonly from_run?: string; readonly to_run?: string } = {}): Change[] => {
    const out: Change[] = [], spansOf = (f: Figures) => spans([...f.window].sort((x, y) => x - y)).map(hours => `${f.local(hours[0]!)}-${f.local(hours.at(-1)!)}`).join(', ');
    for (const id of b.hazards.keys()) if (!a.hazards.has(id)) out.push({ what: 'hazard', was: null, now: id, hours: b.hazards.get(id)!.map(b.local), ...at });
    for (const id of a.hazards.keys()) if (!b.hazards.has(id)) out.push({ what: 'hazard', was: id, now: null, hours: a.hazards.get(id)!.map(a.local), ...at });
    for (const [id, hours] of a.hazards) { const other = b.hazards.get(id); if (other && !sameTiming(hours, other)) out.push({ what: 'hazard', was: id, now: id, was_hours: hours.map(a.local), hours: other.map(b.local), ...at }); }
    const longer = Math.max(a.window.size, b.window.size);
    const windowMoved = durationChanged(a, b) || (longer > 0 && !enoughOverlap(a, b));
    if (windowMoved) out.push({ what: 'window', was: spansOf(a) || null, now: spansOf(b) || null, hours: [...b.window].sort((x, y) => x - y).map(b.local), ...at });
    if (!longer && a.reason !== b.reason) out.push({ what: 'no_window_reason', was: a.reason, now: b.reason, hours: [], ...at });
    if (a.stars !== null && b.stars !== null && Math.abs(b.stars - a.stars) >= TREND.changeStars) out.push({ what: 'stars', was: a.stars, now: b.stars, hours: [], ...at });
    if (a.gust !== null && b.gust !== null && Math.abs(b.gust - a.gust) >= SPLIT.gustKmh) out.push({ what: 'gust', was: mps(a.gust), now: mps(b.gust), hours: [], ...at });
    if (a.direction !== null && b.direction !== null && (circularSpreadDeg([a.direction, b.direction]) ?? 0) >= SPLIT.directionDeg) out.push({ what: 'wind_direction', was: a.direction, now: b.direction, hours: [], ...at });
    return out;
  };
  const changes = diff(was, now);
  // Through a middle run, each step is listed with the two runs it joins, unless the whole change already is.
  if (all.length === 3) {
    const [newestRun, middleRun, oldestRun] = kept.map(run => run.run), listed = new Set(changes.map(change => JSON.stringify(change)));
    const steps = [...diff(was, all[1]!, { from_run: oldestRun, to_run: middleRun }), ...diff(all[1]!, now, { from_run: middleRun, to_run: newestRun })];
    for (const step of steps) { const { from_run: _from, to_run: _to, ...change } = step; if (!listed.has(JSON.stringify(change))) changes.push(step); }
  }
  const starsMove = now.stars !== null && was.stars !== null ? now.stars - was.stars : 0;
  const pairSteady = (a: Figures, b: Figures) => {
    const longer = Math.max(a.window.size, b.window.size);
    const windows = longer === 0 ? a.reason === b.reason : enoughOverlap(a, b);
    return windows && (a.stars === null || b.stars === null || Math.abs(a.stars - b.stars) < TREND.changeStars) && sameHazards(a, b)
      && (a.gust === null || b.gust === null || Math.abs(a.gust - b.gust) < SPLIT.gustKmh)
      && (a.direction === null || b.direction === null || (circularSpreadDeg([a.direction, b.direction]) ?? 0) < SPLIT.directionDeg);
  };
  const steady = all.every((a, i) => all.slice(i + 1).every(b => pairSteady(a, b)));
  const lost = was.window.size > 0 && !now.window.size, gained = now.window.size > 0 && !was.window.size;
  const shrank = grow < 0 && moved, grew = grow > 0 && moved;
  const between = all.length < 3 || all[1]!.stars === null || now.stars === null || was.stars === null || (all[1]!.stars - now.stars) * (all[1]!.stars - was.stars) <= 0;
  const verdict: Trend = steady ? 'steady'
    : newHazards.length || lost || shrank || (starsMove <= -TREND.changeStars && between) ? 'worse'
      : !newHazards.length && (gained || grew || (starsMove >= TREND.changeStars && between) || goneHazards.length) ? 'better' : 'shifting';
  return { verdict, reason: null as TrendReason | null, changes: steady ? [] : changes, runs: kept.map((run, i) => row(run, all[i]!)), span_hours: Math.round((newest.cycleMs - kept.at(-1)!.cycleMs) / HOUR) };
}
