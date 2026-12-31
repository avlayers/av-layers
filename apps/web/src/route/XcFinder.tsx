/** Lazy XC route finder page (`fai`, `flat`, `oar`, `open`) in the Route pane. */
import {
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
import {
  bearing,
  callText,
  distance,
  NO_CALL,
  pointName,
  ROUTE_SPEEDS,
  routeLine,
  WAITING,
  type Format,
  type Settled
} from '@av/pilot';
import { clamp, MINUTE_MS, minBy } from '@av/air/math';
import type { IconName } from '@av/tokens/icons';
import { Blank, Icon, Mark, Segments, Svg, Toggle } from '@av/ui';
import { useEffect, useRef } from 'preact/hooks';
import { clockNow, msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { routeRun } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { isSavingData } from '../core/net.ts';
import { activeSchedule, CLEARANCE, isSameLine, keptRoute, scheduled, showLine } from '../core/routes.ts';
import { define, named, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { assign, NO_SCHEDULE, ownSpeed, S } from '../core/state.ts';
import { dayOf, exactHour, isOnBar } from '../core/time.ts';
import { XC_WING_OPTIONS } from '../core/xc-wings.ts';
import { useLoadedRows } from '../parts/loadedRows.ts';
import { beginTask, xcOrigin, type NamedStanding } from './commands.ts';
import { verdictAlong, verdictOffered } from './flight.ts';
import { thumb } from './Saved.tsx';
import { XcWait } from './XcWait.tsx';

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
/** Its sign and name, and for a hazard its name along the way. */
type CauseRow = readonly [IconName, string, string?];
const UNFLYABLE_CAUSE: Readonly<Record<XcUnflyableCause, CauseRow>> = {
  'airspace-surface': ['air', 'Airspace', 'Airspace'],
  'airspace-ceiling': ['air', 'Airspace', 'Airspace'],
  storm: ['storm', 'Thunderstorm', 'Storms'],
  rain: ['rain', 'Rain', 'Rain'],
  'low-cloud': ['cloud', 'Low cloud', 'Low cloud'],
  gusts: ['gust', 'Gusts', 'Gusts'],
  'wind-aloft': ['aloft', 'Wind aloft', 'Wind aloft'],
  hazard: ['hazard', 'Hazard at start', 'Hazard'],
  'low-top': ['top', 'Low top'],
  'no-lift': ['sink', 'No lift'],
  'no-route': ['route', 'No XC route'],
  unavailable: ['help', 'No forecast'],
  'outside-domain': ['globe', 'Outside coverage'],
  'no-daylight': ['moon', 'Night']
};

let aOrigin = '';
let aMode: XcWindow | '' = '';
let qMs = 0;
let appMs = 0;

const near60s = (a: number, b: number): boolean => Math.abs(a - b) < MINUTE_MS;

function xcEstimate(origin: Standing): Reading<XcEstimate> {
  const originKey = `${origin.lat.toFixed(4)},${origin.lon.toFixed(4)}`;
  const startMode = S.xc.start;
  const date = clockNow().date(dayOf(S.t));
  const oClock = feed().clock(origin);
  let nowMs = msOf(S.t);
  if (startMode === 'day') {
    nowMs = oClock.lack
      ? Date.parse(date) + 432e5 - Math.round(origin.lon * 24e4)
      : oClock.ms(oClock.day(date) * 24 + 12);
  }
  const sameTime =
    aMode === startMode &&
    (near60s(nowMs, qMs) || (startMode !== 'day' && S.route.suggestedMode !== null && near60s(nowMs, appMs)));
  if (aOrigin !== originKey || !sameTime) {
    qMs = nowMs;
    appMs = 0;
    aOrigin = originKey;
    aMode = startMode;
  }
  return feed().xcRoutes(origin, qMs, S.xc.polar, chosen(), startMode, S.route.includeControlled);
}

/** The route of a task as a tap opens it, and its start. */
function planOf(estimate: XcEstimate, task: XcTask) {
  const points = routeLine(task.turnpoints.map(tp => tp.at));
  const { legSpeeds, startMs, launchDwellS } = task;
  const schedule =
    estimate.from.buildId && legSpeeds?.length === points.length - 1 && legSpeeds.every(v => v > 0)
      ? scheduled(estimate.from, estimate.polar, startMs, legSpeeds, launchDwellS)
      : NO_SCHEDULE;
  const clock = clockNow();
  const t = clock.t(startMs);
  return {
    route: {
      points,
      own: ownSpeed(S),
      speed: clamp(task.averageSpeedMps, ...ROUTE_SPEEDS),
      overGround: true,
      ...schedule
    },
    start: isOnBar(t) ? t : exactHour(clock, startMs)
  };
}
/** The verdict that the planner gives a task. The weather of a whole list is several MB, too much for a data saver. */
function callOf(estimate: XcEstimate, task: XcTask, isLoaded: boolean | undefined): Settled {
  if (isLoaded === undefined) return NO_CALL;
  if (!isLoaded) return WAITING;
  const { route, start } = planOf(estimate, task);
  return verdictOffered(route, start);
}
function applyTask(estimate: XcEstimate, task: XcTask): void {
  const { route, start } = planOf(estimate, task);
  const { points } = route;
  const cur = S.route;
  if (!beginTask(points)) return;
  const { points: prev, suggestedMode } = cur;
  const isLost = prev.length > 1 && !suggestedMode && !keptRoute(prev) && !isSameLine(points, prev);
  assign(cur, {
    ...route,
    along: null,
    selected: null,
    drawing: false,
    given: false,
    controlled: estimate.controlled,
    suggestedMode: task.mode
  });
  S.t = start;
  appMs = task.startMs;
  showLine();
  if (isLost) toast('route', 'Route replaced', 'route-undo');
  if (!isWide()) S.page = null;
}

define({
  'xc-controlled'() {
    S.route.includeControlled = S.route.includeControlled ? undefined : 'include';
  },
  'route-xc'(raw) {
    const [mode, rank = '0'] = raw.split('.');
    const [origin] = xcOrigin();
    const estimate = origin && valueOf(xcEstimate(origin));
    const task = estimate && choicesOf(estimate, named(XC_MODES_LIST, mode!))[Number(rank)];
    if (estimate && task) applyTask(estimate, task);
  }
});

/** The best route of one type, then its alternatives. */
const choicesOf = ({ routes, alternatives = [] }: XcEstimate, mode: XcMode): readonly XcTask[] =>
  [...routes, ...alternatives].filter(t => t.mode === mode);
/** The rows of the list: the best route of each type, then all alternatives. */
function rowsOf(estimate: XcEstimate): readonly (readonly [mode: XcMode, rank: number, task?: XcTask | undefined])[] {
  const all = XC_MODES_LIST.map(m => choicesOf(estimate, m).map((task, i) => [m, i, task] as const));
  return [...all.map(([best], i) => best ?? ([XC_MODES_LIST[i]!, 0] as const)), ...all.flatMap(own => own.slice(1))];
}
/** Compass point of the turnpoint farthest from launch. */
function heading({ turnpoints }: XcTask): string {
  const [from, ...rest] = turnpoints.map(tp => tp.at);
  return pointName(
    bearing(
      from!,
      minBy(rest, at => -distance(from!, at))!
    )
  );
}

function taskNotes(t: XcTask): readonly (readonly [IconName, string])[] {
  const out: (readonly [IconName, string])[] = [];
  if (t.dangerAirspace) out.push(['hazard', t.windAdvisory ? 'Danger · Windy' : 'Danger']);
  else if (t.windAdvisory) out.push(['wind', 'Windy']);
  if (t.domainClipped) out.push(['globe', 'Model edge']);
  if (!t.robustLate30m) out.push(['clock', 'Tight window']);
  return out;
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
  if (d.windMps) {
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
  const [icon, base, near] = UNFLYABLE_CAUSE[cause];
  const fallback = d?.scope === 'corridor' && near ? `${near} nearby` : base;
  const text = d ? detailLabel(d, fallback, fmt, agl) : fallback;
  const ms = Date.parse(d?.validTime ?? '');
  const label = Number.isFinite(ms) ? `${text} · ${fmt.clock(clock.t(ms))}` : text;
  return [icon, label, undefined, near ? 'no' : undefined];
}

const tileBlank = (icon: IconName, label: string, retry?: string, verdict?: 'no') => (
  <div class="wave-blank" role={retry ? undefined : 'status'}>
    <Blank size="tile" icon={icon} label={label} {...(retry && { retry })} {...(verdict && { verdict })} />
  </div>
);
const labelOf = (...parts: readonly (string | false | undefined)[]) => parts.filter(Boolean).join(', ');
const noteChip = ([id, text]: readonly [IconName, string]) => (
  <small key={id}>
    <Icon id={id} size="xs" /> {text}
  </small>
);

function isActiveEstimate({ from, polar, controlled }: XcEstimate): boolean {
  const s = activeSchedule(S.route, msOf(S.t), routeRun(), S.model);
  return (
    !!s &&
    controlled === S.route.controlled &&
    s.polar === polar &&
    s.model === from.model &&
    s.cycle === from.cycle &&
    s.buildId === from.buildId
  );
}

function finderBody(
  r: Reading<XcEstimate>,
  fromName: string | false | undefined,
  origin: NamedStanding | null,
  isLoaded: (row: number) => boolean | undefined
) {
  if (!feed().online || r.state === 'loading') return <XcWait />;
  if (r.state === 'blank') {
    if (r.why === 'offline') return <XcWait online={false} />;
    return r.why === 'failed' ? tileBlank('off', 'Not loaded', 'retry') : tileBlank('help', 'No data');
  }
  const fmt = format();
  const c = origin ? feed().clock(origin) : clockNow();
  const { controlled, routes } = r.value;
  if (!routes.length) return tileBlank(...unflyableBlank(r.value, fmt, c, S.above || Boolean(origin?.isTow)));
  const active = isActiveEstimate(r.value);
  const { clock, wind, units } = fmt;
  return rowsOf(r.value).map(([m, rank, task], row) => {
    const [glyph, name] = MODE_META[m];
    const notes = task ? taskNotes(task) : [];
    const head = (
      <b>
        <span aria-hidden="true">{glyph}</span> {!rank && name}
        {notes.map(noteChip)}
      </b>
    );
    if (!task)
      return (
        <button key={m} class="xc-task" disabled aria-label={labelOf(name, 'unavailable', fromName)}>
          <span>{head}</span>
          <span aria-hidden="true">—</span>
        </button>
      );
    const id = rank ? `${m}.${rank}` : m;
    const dist = fmt.distance(task.metres);
    const pts = `${Math.round(task.xcPoints)} pt`;
    const line = task.turnpoints.map(tp => tp.at);
    const sub = `${clock(c.t(task.startMs))}–${clock(c.t(task.arrivalMs))} · ${wind(task.averageSpeedMps)} ${units.wind}`;
    const pressed =
      active && (!S.route.suggestedMode || S.route.suggestedMode === m) && isSameLine(S.route.points, line);
    const call = pressed ? verdictAlong(S.route.points) : callOf(r.value, task, isLoaded(row));
    return (
      <button
        key={id}
        class="xc-task"
        data-act={`route-xc:${id}`}
        aria-pressed={pressed}
        aria-label={labelOf(
          name,
          heading(task),
          dist,
          pts,
          sub,
          controlled && CLEARANCE,
          ...notes.map(([, text]) => text),
          callText(call),
          fromName
        )}
      >
        <Svg of={thumb(line)} />
        <span>
          {head}
          <small>{sub}</small>
          {controlled && <small>{CLEARANCE}</small>}
        </span>
        <span>
          <strong>{dist}</strong>
          <small>{pts}</small>
        </span>
        {/* a question mark while it loads, because a row without a mark looks like a good one */}
        <Mark kind={call.verdict} soft={call.soft} />
      </button>
    );
  });
}

/** Least height of a row, px. */
const ROW_H = 54;
/** The controls above the list take the height of this many rows. */
const CONTROLS = 2;
const INCLUDE = 'Include controlled airspace';
export function XcFinder() {
  const [origin, inView] = xcOrigin();
  const { list: rows, isLoaded } = useLoadedRows(ROW_H);
  /* marks that are loaded stay when the connection gets slow */
  const isSaving = useRef(true);
  isSaving.current &&= isSavingData();
  /* A wide screen scrolls the whole pane, and with it the verdict. */
  useEffect(() => {
    if (!isWide()) rows.current?.querySelector('.xc-task[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, [rows]);
  return (
    <div class="rows" data-scroll ref={rows}>
      <div class="xc-wing">
        <Segments act="xc-polar:" label="Wing class" value={S.xc.polar} options={XC_WING_OPTIONS} />
        <Segments act="xc-start:" label="Start window" value={S.xc.start} options={XC_WINDOWS} />
      </div>
      <div class="xc-wing">
        <Toggle act="xc-controlled" label={INCLUDE} on={!!S.route.includeControlled}>
          {INCLUDE}
        </Toggle>
      </div>
      {finderBody(origin ? xcEstimate(origin) : LOADING, !inView && origin?.name, origin, row =>
        isSaving.current ? undefined : isLoaded(row + CONTROLS)
      )}
    </div>
  );
}
