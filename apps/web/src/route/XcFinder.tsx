/** Lazy XC route finder page (`fai`, `flat`, `oar`, `open`) in the Route pane. */
import {
  DAYS,
  LOADING,
  valueOf,
  XC_MODES_LIST,
  type Reading,
  type Standing,
  type XcEstimate,
  type XcMode,
  type XcTask,
  type XcUnflyableCause,
  type XcUnflyableDetail,
  type XcWindow
} from '@av/feed';
import { boxOf, GROUND_CELL, isTowField, latLon, ROUTE_SPEEDS, routeLine, type Format, type Pos } from '@av/pilot';
import { clamp } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Blank, Icon, Loading, Segments, Toggle } from '@av/ui';
import { placeNow } from '../core/bars.ts';
import { clockNow, msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { routeRun, stableOrigin } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { activeSchedule, CLEARANCE, isSameLine, keptRoute, scheduled, showLine } from '../core/routes.ts';
import { define, named, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { assign, NO_SCHEDULE, ownSpeed, S } from '../core/state.ts';
import { dayOf, exactHour, noonOf } from '../core/time.ts';
import { XC_WING_OPTIONS } from '../core/xc-wings.ts';
import { beginTask } from './commands.ts';

const XC_WINDOWS = [
  { value: 'hour', show: 'Hour' },
  { value: 'day', show: 'Day' }
] as const;
const MODE_META: Readonly<Record<XcMode, readonly [string, string]>> = {
  fai: ['Δ', 'FAI triangle'],
  flat: ['▽', 'Flat triangle'],
  oar: ['⇄', 'Out & return'],
  open: ['→', 'Open distance']
};
type CauseRow = readonly [IconName, string, string?, 1?];
const UNFLYABLE_CAUSE: Readonly<Record<XcUnflyableCause, CauseRow>> = {
  'airspace-surface': ['air', 'Airspace', 'Airspace nearby', 1],
  'airspace-ceiling': ['air', 'Airspace', 'Airspace nearby', 1],
  storm: ['storm', 'Thunderstorm', 'Storms nearby', 1],
  rain: ['rain', 'Rain', 'Rain nearby', 1],
  'low-cloud': ['cloud', 'Low cloud', 'Low cloud nearby', 1],
  gusts: ['gust', 'Gusts', 'Gusts nearby', 1],
  'wind-aloft': ['aloft', 'Wind aloft', 'Wind aloft nearby', 1],
  hazard: ['hazard', 'Hazard at start', 'Hazard nearby', 1],
  'low-top': ['top', 'Low top'],
  'no-lift': ['sink', 'No lift'],
  'no-route': ['route', 'No XC route'],
  unavailable: ['help', 'No forecast'],
  'outside-domain': ['globe', 'Outside coverage'],
  'no-daylight': ['moon', 'Night']
};
const BLANKS: Partial<Record<string, readonly [IconName, string, string?]>> = {
  outside: ['help', 'No data'],
  unserved: ['help', 'No data'],
  offline: ['nosignal', 'No signal', 'retry']
};

function xcOrigin(): Standing | null {
  const first = stableOrigin(S.route.points);
  const src = first ? launchOfTurnpoint(first) : placeNow();
  if (src.state === 'loading') return null;
  if (valueOf(src)) return valueOf(src)!;
  const at: Pos = first ?? [S.map.x, S.map.y];
  const rel = feed().relief(boxOf([at], 60), GROUND_CELL);
  if (rel.state === 'loading') return null;
  const alt = valueOf(rel)?.at(...at) ?? undefined;
  return { ...latLon(at), ...(alt !== undefined && { alt }) };
}

let aOrigin = '';
let aMode: XcWindow | '' = '';
let aDay = NaN;
let qMs = 0;
let appMs: number | null = null;

const near60s = (a: number, b: number | null): boolean => b !== null && Math.abs(a - b) < 60_000;

function xcEstimateNow(): Reading<XcEstimate> {
  const origin = xcOrigin();
  if (!origin) return LOADING;
  const originKey = `${origin.lat.toFixed(4)},${origin.lon.toFixed(4)}`;
  const startMode = S.xc.start;
  const day = dayOf(S.t);
  const nowMs = msOf(startMode === 'day' ? noonOf(day) : S.t);
  const sameTime =
    aMode === startMode &&
    (startMode === 'day'
      ? aDay === day
      : near60s(nowMs, qMs) || (S.route.suggestedMode !== null && near60s(nowMs, appMs)));
  if (aOrigin !== originKey || !sameTime) {
    qMs = nowMs;
    appMs = null;
    aOrigin = originKey;
    aMode = startMode;
    aDay = day;
  }
  return feed().xcRoutes(origin, qMs, S.xc.polar, chosen(), startMode, S.route.includeControlled);
}

function applyTask(estimate: XcEstimate, task: XcTask): void {
  const points = routeLine(task.turnpoints.map(tp => tp.at));
  const cur = S.route;
  if (!beginTask(points)) return;
  const { legSpeeds, startMs, launchDwellS } = task;
  const schedule =
    points.length > 1 &&
    estimate.from.buildId &&
    legSpeeds?.length === points.length - 1 &&
    legSpeeds.every(v => Number.isFinite(v) && v > 0)
      ? scheduled(estimate.from, estimate.polar, startMs, legSpeeds, launchDwellS)
      : NO_SCHEDULE;
  const { points: prev, suggestedMode } = cur;
  const isLost = prev.length > 1 && !suggestedMode && !keptRoute(prev) && !isSameLine(points, prev);
  const own = ownSpeed(S);
  assign(cur, {
    points,
    along: null,
    selected: null,
    drawing: false,
    own,
    speed: clamp(task.averageSpeedMps, ...ROUTE_SPEEDS),
    overGround: true,
    ...schedule,
    controlled: estimate.controlled,
    suggestedMode: task.mode
  });
  const clock = clockNow();
  const clamped = exactHour(clock, startMs);
  const raw = clock.t(startMs);
  S.t = !near60s(msOf(clamped), startMs) && dayOf(raw) >= 0 && dayOf(raw) < DAYS ? raw : clamped;
  appMs = startMs;
  showLine();
  if (isLost) toast('route', 'Route replaced', 'route-undo');
  if (!isWide()) S.page = null;
}

define({
  'xc-controlled'() {
    S.route.includeControlled = S.route.includeControlled ? undefined : 'include';
  },
  'route-xc'(raw) {
    const mode = named(XC_MODES_LIST, raw);
    const estimate = valueOf(xcEstimateNow());
    const task = estimate?.routes.find(route => route.mode === mode);
    if (estimate && task) applyTask(estimate, task);
  }
});

function taskNote(t: XcTask): readonly [IconName, string] | null {
  if (t.dangerAirspace) return ['hazard', t.windAdvisory ? 'Danger · Windy' : 'Danger'];
  if (t.windAdvisory) return ['wind', 'Windy'];
  if (t.domainClipped) return ['globe', 'Model edge'];
  return t.robustLate30m ? null : ['clock', 'Tight window'];
}

function detailLabel(d: XcUnflyableDetail, fallback: string, fmt: Format, agl: boolean): string {
  if (d.scope === 'corridor') return fallback;
  if (d.cause === 'airspace-ceiling') {
    if (d.flightLevel !== undefined) return `Airspace FL${d.flightLevel}`;
    if (d.ceilingM !== undefined) {
      let datum = '';
      if (d.ceilingDatum === 'AGL') datum = ' AGL';
      else if (agl) datum = ' MSL';
      return `Airspace ${fmt.altitude(d.ceilingM)}${datum}`;
    }
  }
  if (d.windMps !== undefined && d.windMps > 0) {
    if (d.cause === 'gusts') {
      const n = Math.ceil(d.windMps / fmt.step - 1e-6);
      return `Gusts ${fmt.units.wind === 'm/s' ? (n / 10).toFixed(1) : n} ${fmt.units.wind}`;
    }
    if (d.cause === 'wind-aloft') return `Wind aloft ${fmt.wind(d.windMps)} ${fmt.units.wind}`;
  }
  return fallback;
}

function unflyableBlank(
  { unflyableReason: why, unflyableDetail: d }: Pick<XcEstimate, 'unflyableReason' | 'unflyableDetail'>,
  fmt: Format,
  clock: ReturnType<typeof clockNow>,
  agl: boolean
): readonly [IconName, string, undefined, 'no'?] {
  const cause: XcUnflyableCause = d?.cause ?? why ?? 'unavailable';
  const [icon, base, near, haz] = UNFLYABLE_CAUSE[cause];
  const fallback = d?.scope === 'corridor' && near ? near : base;
  const text = d ? detailLabel(d, fallback, fmt, agl) : fallback;
  const ms = d?.validTime ? Date.parse(d.validTime) : NaN;
  const label = Number.isFinite(ms) ? `${text} · ${fmt.clock(clock.t(ms))}` : text;
  return [icon, label, undefined, haz ? 'no' : undefined];
}

const tileBlank = (icon: IconName, label: string, retry?: string, verdict?: 'no') => (
  <div class="wave-blank" role={retry ? undefined : 'status'}>
    <Blank size="tile" icon={icon} label={label} {...(retry && { retry })} {...(verdict && { verdict })} />
  </div>
);

function originIsAgl(): boolean {
  if (S.above) return true;
  const first = stableOrigin(S.route.points);
  const spot = valueOf(first ? launchOfTurnpoint(first) : placeNow());
  return Boolean(spot && isTowField(spot));
}

function finderBody(r: Reading<XcEstimate>) {
  if (r.state === 'loading')
    return (
      <div class="picture-wait">
        <Loading label="Finding XC routes" />
      </div>
    );
  if (r.state === 'blank') return tileBlank(...(BLANKS[r.why] ?? ['off', 'Not loaded', 'retry']));
  const { from, polar, controlled, routes } = r.value;
  if (!routes.length) return tileBlank(...unflyableBlank(r.value, format(), clockNow(), originIsAgl()));
  const s = activeSchedule(S.route, msOf(S.t), routeRun(), S.model);
  const active =
    !!s &&
    controlled === S.route.controlled &&
    s.polar === polar &&
    s.model === from.model &&
    s.cycle === from.cycle &&
    s.buildId === from.buildId;
  const { clock, distance, wind, units } = format();
  const c = clockNow();
  return XC_MODES_LIST.map(m => {
    const [glyph, name] = MODE_META[m];
    const head = (
      <b>
        <span aria-hidden="true">{glyph}</span> {name}
      </b>
    );
    const task = routes.find(t => t.mode === m);
    if (!task)
      return (
        <button key={m} class="xc-task" disabled aria-label={`${name}, unavailable`}>
          <span>{head}</span>
          <span aria-hidden="true">—</span>
        </button>
      );
    const dist = distance(task.metres);
    const pts = `${Math.round(task.xcPoints)} pt`;
    const sub = `${clock(c.t(task.startMs))}–${clock(c.t(task.arrivalMs))} · ${wind(task.averageSpeedMps)} ${units.wind}`;
    const note = taskNote(task);
    const pressed =
      active &&
      (!S.route.suggestedMode || S.route.suggestedMode === m) &&
      isSameLine(
        S.route.points,
        task.turnpoints.map(tp => tp.at)
      );
    return (
      <button
        key={m}
        class="xc-task"
        data-act={`route-xc:${m}`}
        aria-pressed={pressed}
        aria-label={[name, dist, pts, sub, controlled && CLEARANCE, note?.[1]].filter(Boolean).join(', ')}
      >
        <span>
          {head}
          <small>{sub}</small>
          {controlled && <small>{CLEARANCE}</small>}
        </span>
        <span>
          <strong>{dist}</strong>
          <small>
            {pts}
            {note && (
              <>
                {' · '}
                <Icon id={note[0]} size="xs" /> {note[1]}
              </>
            )}
          </small>
        </span>
      </button>
    );
  });
}

const INCLUDE = 'Include controlled airspace';
export function XcFinder() {
  return (
    <div class="rows" data-scroll>
      <div class="xc-wing">
        <Segments act="xc-polar:" label="Wing class" value={S.xc.polar} options={XC_WING_OPTIONS} />
        <Segments act="xc-start:" label="Start window" value={S.xc.start} options={XC_WINDOWS} />
      </div>
      <div class="xc-wing">
        <Toggle act="xc-controlled" label={INCLUDE} on={!!S.route.includeControlled}>
          {INCLUDE}
        </Toggle>
      </div>
      {finderBody(xcEstimateNow())}
    </div>
  );
}
