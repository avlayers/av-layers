import { ApiError, buildGustHazardKmh, comparableRuns, compensatedGustKmh, eligibleRun, isFineModel, isGoneRun, lateRun, localMs, modelCore, nextDay, previousRun, siteDay, type PinnedBuild, type PointFrame } from '@av/client';
import { resolveSiteTimeZone } from '@av/client/timezone';
import { VISIBILITY_MODELS } from '@av/contracts/model-options';
import { getProduct, MODEL_IDS } from '@av/contracts/models';
import { renderedFrames, type ModelId } from '@av/contracts/publication';
import { windFromComponents } from '@av/soaring';
import { agreement, trend, type CompareHour, type CompareModel, type TrendRun } from './compare-verdict.ts';
import { autoPicker, basis, covers, today, weekday, type Api, type Options, type Place } from './runs.ts';
import { daylightHourOpen, judgeHour, localTime, lowVisibility, MELLOW, minVisibility, NOT_ASSESSED, remainingDaylightHours, round, rulesOf, windHeightUncertain, type Rules } from './hours.ts';
import { launchByDeadline, launchAt, launchName, siteAt, type LaunchAt } from './launches.ts';
import { ATTRIBUTION } from './site-catalogue.ts';
import { UpstreamLimitError } from './upstream.ts';

interface CompareRequest extends Place {
  readonly date?: string;
  readonly days?: number;
  readonly goal?: 'soaring' | 'xc' | 'mellow';
  readonly limits?: Rules['limits'];
  readonly between?: Rules['between'];
  readonly launch_altitude_msl_m?: number;
  readonly since_run?: string;
}

const HOUR = 3_600_000, CHAIN_GAP_MS = 6 * HOUR, KEPT_MS = 48 * HOUR, READ_MS = 20_000;
/** Requests one call may make, a ceiling under the 200 cap: measured live 37 for one Swiss day and 48 for three Virginia days, trends included. */
const CEILING = 120, AT_ONCE = 4;
/** Trends read for at most this many reference models in one call. */
const TREND_MODELS = 2;
/** Hazards of the wind: a model whose ground is far from the launch has them, yet they never split. */
const WIND_HAZARDS = new Set(['gusts', 'wind-low', 'wind-aloft']);
/** Reasons of the wind, dropped for such a model, which is judged on lift, stars and the rest. */
const WIND_REASONS = new Set(['under-your-wind', 'over-your-wind', 'over-your-gust', 'wind-aloft-over-your-wind', 'wind-aloft-over-your-gust', 'wind-outside-your-directions', 'above-mellow-limits']);
type Unread = 'budget' | 'cut_off' | 'expired' | 'failed';

/** Requests a run's read costs: its manifest, then sample and profile pages for `frames` (about 36 a page, the first frame alone). */
const cost = (frames: number) => 1 + 2 * (1 + Math.ceil(Math.max(0, frames - 1) / 36));

/** Runs `jobs` `AT_ONCE` at a time, in order. */
async function pool<T>(jobs: readonly (() => Promise<T>)[]): Promise<T[]> {
  const out: T[] = [], queue = jobs.map((job, i) => [job, i] as const);
  await Promise.all(Array.from({ length: AT_ONCE }, async () => { for (let next = queue.shift(); next; next = queue.shift()) out[next[1]] = await next[0](); }));
  return out;
}

const NOT_JUDGED: Readonly<Record<string, string>> = {
  reference_unread: 'the forecast point and find use could not be read',
  core_unread: 'a finer model did not load, so its family could not vote',
  core_stale: 'a model\'s run is late, so its family could not vote',
  after_window_unchecked: 'the hours after the window are covered by one model family only',
  unchecked_hours: 'some hours that matter could not be checked',
  under_3_shared_hours: 'the model families share under 3 hours of the day',
  no_daylight_left: 'no daylight hours are left in the day',
  some_models_have_windows: 'some models still have window hours the families do not share for 2 h or more, so they do not agree there is none',
  wind_one_core: 'only one model family checked the wind at this height',
  launch_height_unknown: 'the launch height is unknown: give launch_altitude_msl_m'
};
const MOVED: Readonly<Record<string, string>> = { steady: 'held', better: 'improved', worse: 'got worse', shifting: 'shifted' };

function visibilityOf(row: CompareModel, day: readonly CompareHour[], daylight: readonly number[], label: (ms: number) => string) {
  if (!day.length || !VISIBILITY_MODELS.includes(row.model)) return {};
  if (day.every(hour => hour.visibilityM === null)) return { visibility_unread: true };
  const unread = daylight.filter(ms => ms <= row.lastMs && row.hours.get(ms)?.visibilityM == null);
  const low = day.filter(lowVisibility);
  return { ...minVisibility(low), ...low.length ? { low_visibility_hours: low.map(hour => hour.local) } : {},
    ...unread.length ? { visibility_unread_hours: unread.map(label) } : {} };
}

/** The one sentence an assistant quotes for a day. */
function meaning(voted: ReturnType<typeof agreement>, moved: { readonly verdict: string; readonly runs: readonly unknown[]; readonly span_hours: number | null }, unread: readonly string[], stale: readonly string[], height: string, direction: string): string {
  const families = `The ${('agreeing_cores' in voted ? voted.agreeing_cores : []).map(core => core.toUpperCase()).join(' and ')} model families`, stars = 'stars_range' in voted && voted.stars_range ? ` (${voted.stars_range[0]}-${voted.stars_range[1]} stars)` : '';
  const showHazard = (id: string, cores: readonly string[], hours: readonly string[]) => `, and ${cores.map(core => core.toUpperCase()).join(' and ')} ${cores.length > 1 ? 'show' : 'shows'} ${id} at ${hours.join(', ')}`;
  const after = 'shared_hazards' in voted && voted.shared_hazards ? Object.entries(voted.shared_hazards).flatMap(([id, row]) => {
    if (!row.cores_by_hour) return [showHazard(id, row.cores, row.hours)];
    const groups = new Map<string, { cores: readonly string[]; hours: string[] }>();
    for (const [hour, list] of Object.entries(row.cores_by_hour)) {
      const key = list.join(), group = groups.get(key) ?? { cores: list, hours: [] };
      group.hours.push(hour); groups.set(key, group);
    }
    return [...groups.values()].map(group => showHazard(id, group.cores, group.hours));
  }).join('') : '';
  const agree = voted.verdict === 'agree_window' ? `${families} agree on a window ${voted.agreed_hours[0]}-${voted.agreed_hours.at(-1)}${stars}${after}, on the checks this tool runs`
    : voted.verdict === 'agree_no_window' ? `${families} agree there is no flying window, on the checks this tool runs`
      : voted.verdict === 'split' ? `The models split on ${[...new Set(voted.differ.map(row => row.what.replace('_', ' ')))].join(', ')}: agreement is not established`
        : voted.verdict === 'one_core' ? 'Only one model family\'s runs reach these hours, so agreement between independent models is not established'
          : `Agreement is not established: ${NOT_JUDGED[voted.reason ?? ''] ?? 'not judged'}${voted.reason === 'core_stale' && stale.length ? ` (${stale.join(', ')})` : ''}`;
  const runs = moved.verdict === 'not_compared' ? 'earlier runs were not compared' : `the reference model's forecast ${MOVED[moved.verdict]} over ${moved.runs.length} runs spanning ${moved.span_hours} h`;
  const notes = [...unread.length ? [`not read: ${unread.join(', ')}`] : [],
    ...height === 'not_checked' ? ['launch height unknown, so cloud on launch and lift above launch were not checked'] : [],
    ...height === 'model_ground' ? ['launch height unknown, so cloud on launch and lift above launch were checked against the finest model\'s ground'] : [],
    ...direction === 'not_checked' ? ['launch facing unknown, so the wind direction against the launch was not checked'] : []];
  return `${agree}; ${runs}.${notes.map(note => ` ${note[0]!.toUpperCase()}${note.slice(1)}.`).join('')}`;
}

/** A date compare cannot answer: the runs it reads are kept 48 h and cover three days at most. */
export class CompareDateError extends RangeError {}

/** The `compare` tool: every model at one place over 1-3 days, how far their cores agree, and how the reference model's runs moved. */
export async function compareForecast(api: Api, request: CompareRequest, options: Options) {
  const place = { lat: request.lat, lon: request.lon }, now = options.now();
  const zone = resolveSiteTimeZone(place.lat, place.lon), timeZone = zone.timeZone, localToday = today(now, timeZone);
  const dates = [request.date ?? localToday];
  while (dates.length < (request.days ?? 1)) dates.push(nextDay(dates.at(-1)!));
  const last = nextDay(nextDay(localToday));
  if (dates[0]! < localToday) throw new CompareDateError(`compare reads today (${localToday}) to ${last} at the place. Past dates are not available yet`);
  if (dates.at(-1)! > last) throw new CompareDateError(`compare reads today (${localToday}) to ${last} at the place: ask for fewer days or an earlier date`);
  const signal = AbortSignal.any([options.signal, AbortSignal.timeout(READ_MS)]);
  const rules: Rules = rulesOf(request);
  let spent = 0;
  const admit = (frames: number) => { const need = cost(frames); if (spent + need > CEILING) return false; spent += need; return true; };
  const lookup: Promise<LaunchAt | null> = launchAt(options.appOrigin, place, signal).catch(() => null);

  // Each day's remaining daylight, and 3 h after the last live daylight hour for what follows a late window.
  const days = dates.map(date => {
    const light = siteDay(date, timeZone, place);
    const daylightHours = remainingDaylightHours(light, now);
    const lookaheadEnd = daylightHours.length ? daylightHours.at(-1)! + 3 * HOUR : -Infinity;
    return { date, light, daylightHours, lookaheadEnd };
  });
  const wants = (ms: number) => ms + HOUR > now && days.some(({ light, daylightHours, lookaheadEnd }) =>
    daylightHourOpen(light, ms, now) || (daylightHours.length > 0 && ms > daylightHours.at(-1)! && ms <= lookaheadEnd));
  const lastOf = (build: PinnedBuild) => Date.parse(renderedFrames(build.manifest).at(-1)?.validTime ?? '');

  /** One run's mapped frames at the place, or why they could not be read. */
  type Read = { readonly frames: readonly PointFrame[]; readonly groundM: number | null } | { readonly frames?: undefined; readonly unread: Unread };
  const why = (error: unknown): Unread => error instanceof UpstreamLimitError ? 'budget' : signal.aborted ? 'cut_off' : isGoneRun(error) ? 'expired' : 'failed';
  const read = async (build: PinnedBuild, visibility = false): Promise<Read> => {
    const wanted = renderedFrames(build.manifest).filter(frame => wants(Date.parse(frame.validTime)));
    if (!wanted.length) return { frames: [], groundM: null };
    if (!admit(wanted.length)) return { unread: 'budget' };
    const loader = api.pointSeries(build, place, { terrain: false, visibility });
    try {
      const { frames } = await loader.load('forecast', signal, { only: new Set(wanted.map(frame => frame.id)) });
      return { frames, groundM: frames.find(frame => frame.profile?.modelTerrainM != null)?.profile?.modelTerrainM ?? null };
    } catch (error) {
      if (options.signal.aborted) throw error;
      return { unread: why(error) };
    } finally { loader.dispose(); }
  };

  // The reference model of each day is what point and find read; it is read first.
  const pick = autoPicker(api, place, signal, options.now, rules.xc ? dates : []), references = new Map<string, PinnedBuild | Unread | null>();
  for (const date of dates) references.set(date, await pick(date, timeZone).catch((error: unknown) => { if (options.signal.aborted) throw error; return why(error); }));
  const picked = (date: string) => { const build = references.get(date); return build && typeof build === 'object' ? build : null; };
  const refModels = [...new Set(dates.flatMap(date => picked(date)?.manifest.model ?? []))];
  const models = MODEL_IDS.filter(model => covers(model, place)).sort((a, b) => Number(refModels.includes(b)) - Number(refModels.includes(a)));
  const unread: Record<string, string> = {}, absentRun = new Set<ModelId>();
  const latest = await Promise.all(models.map(async model => {
    const known = dates.map(picked).find(build => build?.manifest.model === model);
    try { return known ?? await api.latest(model, { signal }); }
    catch (error) {
      if (options.signal.aborted) throw error;
      // No run at all is no model here; any other failure leaves the model's family a member short.
      if (error instanceof ApiError && error.status === 404) absentRun.add(model); else unread[model] = why(error);
      return null;
    }
  }));
  const out = (b: PinnedBuild) => !!api.isWithdrawn?.(b.manifest.model, b.manifest.buildId);
  const builds = latest.flatMap(build => build && !out(build) ? [build] : []);
  const reads = await pool(builds.map(build => () => read(build, VISIBILITY_MODELS.includes(build.manifest.model))));
  const found = await launchByDeadline(lookup);

  // The height wind is judged at: the launch's or the pilot's, else the finest read model's ground.
  const dx = (model: ModelId) => getProduct(model)?.nominalDxMeters ?? Infinity;
  const fine = builds.flatMap((build, i) => { const row = reads[i]!; return row.frames && row.groundM !== null && isFineModel(build.manifest.model) && !out(build) ? [{ model: build.manifest.model, groundM: row.groundM }] : []; })
    .sort((a, b) => dx(a.model) - dx(b.model))[0] ?? null;
  const { site, height, direction } = siteAt(found, request, fine?.groundM ?? null);
  const heightKnown = site.altitude !== undefined;

  /** One frame as `compare` weighs it: `judgeHour`'s verdict with, off the launch's height, the wind set aside. */
  const weigh = (frame: PointFrame, build: PinnedBuild, groundM: number | null, windChecked: boolean): CompareHour => {
    const ms = Date.parse(frame.validTime), daylight = days.some(({ light }) => daylightHourOpen(light, ms, now));
    const judged = judgeHour({ frame }, build, { timeZone, now, mapped: true, rules, launch: site, uncertain: windHeightUncertain(groundM, site.altitude) });
    const { hour } = judged, climbOver = rules.goal === 'mellow' && rules.limits?.max_climb_mps === undefined && (hour.climb_mps ?? 0) >= MELLOW.climb;
    const kept = judged.reasons.filter(reason => windChecked || reason.kind !== 'launch_fit' && !WIND_HAZARDS.has(reason.id) && !(WIND_REASONS.has(reason.id) && !(reason.id === 'above-mellow-limits' && climbOver)));
    const raw = judged.gustRawKmh, gust = raw === null ? null : compensatedGustKmh(raw, hour.wind_10m.gust_window_h);
    // For mellow a wind caution keeps an hour out as a hazard does.
    const wind = [...hour.hazards, ...rules.goal === 'mellow' ? hour.cautions ?? [] : []].filter(id => WIND_HAZARDS.has(id));
    const u = frame.layers['bl-mean-wind-u'], v = frame.layers['bl-mean-wind-v'];
    const bl = u?.status === 'valid' && v?.status === 'valid' ? windFromComponents(u.value, v.value) : null;
    return {
      ms, local: hour.local_time ?? '', daylight, window: !daylight || kept.some(reason => reason.kind !== 'unchecked') ? false : kept.length ? null : true,
      hazards: [...hour.hazards.filter(id => !WIND_HAZARDS.has(id)), ...hour.advisories.filter(id => id === 'storm-risk')], windHazards: [...new Set(wind)],
      stars: hour.stars, visibilityM: judged.visibilityM, gustKmh: gust, gustRawKmh: raw, gustLimitKmh: buildGustHazardKmh(build),
      wind10m: hour.wind_10m.mps === null || hour.wind_10m.from_deg === null ? null : { kmh: hour.wind_10m.mps * 3.6, fromDeg: hour.wind_10m.from_deg },
      windBl: bl && bl.speedMps !== null && bl.directionDeg !== null ? { kmh: bl.speedMps * 3.6, fromDeg: bl.directionDeg } : null,
      liftTopMslM: hour.lift_top_msl_m, noLift: !!hour.no_lift, out: kept[0]?.id ?? null
    };
  };
  const hoursOf = (build: PinnedBuild, frames: readonly PointFrame[], groundM: number | null, windChecked: boolean) => new Map(frames.map(frame => { const hour = weigh(frame, build, groundM, windChecked); return [hour.ms, hour] as const; }));
  const windCheckedAt = (groundM: number | null) => !windHeightUncertain(groundM, site.altitude ?? fine?.groundM);

  type Compared = CompareModel & { readonly run: string; readonly groundM: number | null; readonly build: PinnedBuild; readonly frames: readonly PointFrame[] };
  const compared: Compared[] = [], absent: CompareModel[] = [];
  const coreOf = (model: ModelId, build: PinnedBuild | null) => { const forcing = build?.manifest.source?.forcingModel; return modelCore(model, typeof forcing === 'string' ? forcing : undefined); };
  // An unread model stays in its family with every hour missing, so a coarser member never speaks for it.
  const leaveOut = (model: ModelId, build: PinnedBuild | null, reason: string) => {
    unread[model] = reason;
    const core = coreOf(model, build);
    if (core) absent.push({ model, core, gridKm: dx(model) / 1000, stale: false, windChecked: false, lastMs: build ? lastOf(build) : Infinity, hours: new Map() });
  };
  models.forEach((model, i) => { const build = latest[i]; if (!build) { if (!absentRun.has(model)) leaveOut(model, null, unread[model] ?? 'failed'); } else if (out(build)) leaveOut(model, build, 'rolled_back'); });
  builds.forEach((build, i) => {
    const row = reads[i]!, model = build.manifest.model, core = coreOf(model, build);
    if (out(build)) return;
    if (!row.frames) { leaveOut(model, build, row.unread); return; }
    if (!core) { unread[model] = 'failed'; return; }
    // A domain's box can hold the place while its data does not: such a model is no model here.
    if (row.frames.length && row.frames.every(frame => Object.values(frame.layers).every(cell => cell?.status === 'outside-domain'))) return;
    const windChecked = windCheckedAt(row.groundM);
    compared.push({ model, core, gridKm: dx(model) / 1000, stale: lateRun(model, build.manifest.cycle, now), windChecked, lastMs: lastOf(build),
      hours: hoursOf(build, row.frames, row.groundM, windChecked), run: build.manifest.buildId, groundM: row.groundM, build, frames: row.frames });
  });
  const voters = [...compared, ...absent];

  // Trends: the reference model's earlier runs, each at least 6 h older than the last, within the 48 h kept; at most two models.
  // Every run is judged with its wind, as point judges it, even where the model's ground is far from the launch.
  type ChainReason = 'since_run_other_model' | 'since_run_gone' | 'since_run_rated_differently' | 'since_run_is_newest' | 'since_run_unread' | 'budget';
  type Skipped = 'budget' | 'rated_differently' | 'runs_unread';
  const trends = new Map<ModelId, { runs: TrendRun[]; reason?: ChainReason; skipped?: Skipped }>();
  for (const model of refModels.slice(0, TREND_MODELS)) {
    const newest = compared.find(row => row.model === model);
    if (!newest) continue;
    const runs: TrendRun[] = [{ run: newest.run, cycleMs: Date.parse(newest.build.manifest.cycle), hours: hoursOf(newest.build, newest.frames, newest.groundM, true) }];
    const since = request.since_run, kept = newest.build.retained ?? [], ok = (id: string) => eligibleRun(newest.build, id, api);
    if (since === newest.run) { trends.set(model, { runs, reason: 'since_run_is_newest' }); continue; }
    if (since && (!kept.some(entry => entry.buildId === since) || !ok(since))) { trends.set(model, { runs, reason: compared.some(row => row.model !== model && (row.run === since || row.build.retained?.some(entry => entry.buildId === since))) ? 'since_run_other_model' : 'since_run_gone' }); continue; }
    const picks: string[] = since ? [since] : [];
    for (let before = newest.build.manifest.cycle; !since && picks.length < 2;) {
      const entry = previousRun(newest.build, now, { before, minGapMs: CHAIN_GAP_MS, maxGapMs: KEPT_MS - (Date.parse(newest.build.manifest.cycle) - Date.parse(before)), api });
      if (!entry) break;
      picks.push(entry.buildId); before = entry.cycle;
    }
    const older = await pool(picks.map(id => async (): Promise<TrendRun | Unread | 'rated_differently'> => {
      try {
        const build = await api.run(model, id, { signal });
        if (!ok(id)) return 'expired';
        if (!comparableRuns(newest.build, build)) return 'rated_differently';
        const row = await read(build);
        return !ok(id) ? 'expired' : row.frames ? { run: id, cycleMs: Date.parse(build.manifest.cycle), hours: hoursOf(build, row.frames, row.groundM, true) } : row.unread;
      } catch (error) { if (options.signal.aborted) throw error; return why(error); }
    }));
    const got = older.filter((run): run is TrendRun => typeof run === 'object'), missed = older.filter((run): run is Unread | 'rated_differently' => typeof run === 'string');
    const reason: ChainReason | undefined = !since || got.length ? undefined : missed[0] === 'rated_differently' ? 'since_run_rated_differently' : missed[0] === 'expired' ? 'since_run_gone' : missed[0] === 'budget' ? 'budget' : 'since_run_unread';
    const skipped: Skipped | undefined = missed.includes('budget') ? 'budget' : missed.includes('rated_differently') ? 'rated_differently' : missed.some(run => run === 'cut_off' || run === 'failed') ? 'runs_unread' : undefined;
    trends.set(model, { runs: [...runs, ...got], ...reason ? { reason } : {}, ...skipped ? { skipped } : {} });
  }

  const spansOf = (list: readonly CompareHour[]) => list.reduce<CompareHour[][]>((out, hour) => { const last = out.at(-1); if (last && hour.ms - last.at(-1)!.ms === HOUR) last.push(hour); else out.push([hour]); return out; }, [])
    .map(run => ({ from: run[0]!.local, to: run.at(-1)!.local }));
  const answerDays = days.map(({ date, light, daylightHours, lookaheadEnd }) => {
    const reference = references.get(date) ?? null, head = { date, weekday: weekday(date) };
    if (typeof reference === 'string') return { ...head, kind: 'not_read' as const, reason: reference, meaning: `The forecast point reads for this day could not be read (${reference}), so nothing was compared.` };
    if (!reference) return { ...head, kind: 'out_of_horizon' as const };
    const refModel = reference.manifest.model;
    const over = !daylightHours.length;
    const readHours = compared.flatMap(row => [...row.hours.keys()]).filter(ms => ms >= light.start && ms <= lookaheadEnd);
    const hours = over ? [] : [...new Set([...daylightHours, ...readHours])].sort((a, b) => a - b);
    const coverTo = Math.min(localMs(date, 18 * 60, timeZone), light.sun?.sunset ?? Infinity);
    const label = (ms: number) => localTime(ms, timeZone) ?? new Date(ms).toISOString().slice(11, 16);
    const voted = agreement({ hours, daylightHours, coverTo, reference: refModel, models: voters, soaring: rules.goal === 'soaring', heightUnknown: !heightKnown && !fine, over, label });
    const cover = daylightHours.filter(ms => ms <= coverTo), chain = trends.get(refModel);
    const none = (reason: string) => ({ verdict: 'not_compared' as const, reason, changes: [], runs: [], span_hours: null });
    const chained = chain && !chain.reason ? trend(chain.runs, cover, !!request.since_run, rules.goal === 'soaring') : null;
    const moved = !chain ? none(!compared.some(row => row.model === refModel) ? 'reference_unread' : refModels.indexOf(refModel) >= TREND_MODELS ? 'trend_limit' : 'budget') : chain.reason ? none(chain.reason)
      : chained!.reason === 'fewer_than_2_runs' && chain.skipped ? { ...chained!, reason: chain.skipped } : chained!;
    const gaps = Object.fromEntries(compared.flatMap(row => { const missing = daylightHours.filter(ms => ms <= row.lastMs && !row.hours.has(ms)); return missing.length ? [[row.model, `${missing.length}_hours_missing`]] : []; }));
    const notRead = { ...unread, ...gaps };
    const summaries = compared.map(row => {
      const day = daylightHours.flatMap(ms => { const hour = row.hours.get(ms); return hour ? [hour] : []; });
      const hazards = new Map<string, string[]>();
      for (const hour of day) for (const id of [...hour.hazards, ...row.windChecked ? hour.windHazards : []]) hazards.set(id, [...hazards.get(id) ?? [], hour.local]);
      return { model: row.model, run: row.run, core: row.core, grid_km: round(row.gridKm, 1), ground_m: round(row.groundM), age_hours: basis(row.build, now).age_hours,
        state: row.stale ? 'stale' as const : !daylightHours.length ? (row.lastMs >= light.end ? 'read' as const : 'past_its_horizon' as const) : !day.length ? 'past_its_horizon' as const : row.lastMs < daylightHours.at(-1)! ? 'partial' as const : 'read' as const, ...row.windChecked ? {} : { wind: 'unchecked' as const },
        windows: spansOf(day.filter(hour => hour.window === true)), ...hazards.size ? { hazard_hours: Object.fromEntries(hazards) } : {}, ...visibilityOf(row, day, daylightHours, label) };
    });
    const visibility = summaries.flatMap(row => 'min_visibility_m' in row ? [`${row.model.toUpperCase()}${row.state === 'stale' ? ' (late)' : ''} surface visibility down to ${row.min_visibility_m} m.`] : []);
    return { ...head, kind: 'compared' as const, meaning: [...visibility, meaning(voted, moved, Object.keys(notRead), compared.filter(row => row.stale).map(row => row.model), height, direction)].join(' '),
      reference: { model: refModel, run: reference.manifest.buildId }, models: summaries,
      ...Object.keys(notRead).length ? { unread_models: notRead } : {}, agreement: voted, trend: moved };
  });
  return {
    now_utc: new Date(now).toISOString(), place: { ...place, time_zone: timeZone, time_zone_is_utc_fallback: zone.isUtcFallback, today: localToday },
    launch: { ...found?.launch ? launchName(found.launch) : {}, height, direction, reference_height_m: round(site.altitude ?? null) },
    not_assessed: NOT_ASSESSED.filter(item => item !== 'model-agreement' && item !== 'run-change' && (item !== 'launch-fit' || direction === 'your_directions' || direction === 'not_checked')),
    ...(found?.launch ? { attribution: ATTRIBUTION } : {}), requests_estimated: spent, days: answerDays
  };
}
