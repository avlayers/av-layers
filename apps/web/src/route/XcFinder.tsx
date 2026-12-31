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
import { bearing, distance, pointName, ROUTE_SPEEDS, routeLine, type Format } from '@av/pilot';
import { MINUTE_MS, clamp } from '@av/air/math';
import type { IconName } from '@av/tokens/icons';
import { Blank, Icon, Loading, Segments, Svg, Toggle } from '@av/ui';
import { useEffect, useRef } from 'preact/hooks';
import { clockNow, msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { routeRun } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { activeSchedule, CLEARANCE, isSameLine, keptRoute, scheduled, showLine } from '../core/routes.ts';
import { define, named, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { assign, NO_SCHEDULE, ownSpeed, S } from '../core/state.ts';
import { dayOf, exactHour } from '../core/time.ts';
import { XC_WING_OPTIONS } from '../core/xc-wings.ts';
import { beginTask, xcOrigin, type NamedStanding } from './commands.ts';
import { thumb } from './Saved.tsx';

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

let aOrigin = '';
let aMode: XcWindow | '' = '';
let qMs = 0;
let appMs: number | null = null;

const near60s = (a: number, b: number | null): boolean => b !== null && Math.abs(a - b) < MINUTE_MS;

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
    appMs = null;
    aOrigin = originKey;
    aMode = startMode;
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
    given: false,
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
/** Compass point of the turnpoint farthest from launch. */
function heading({ turnpoints }: XcTask): string {
  const [from, ...rest] = turnpoints.map(tp => tp.at);
  return pointName(
    bearing(
      from!,
      rest.reduce((a, b) => (distance(from!, b) > distance(from!, a) ? b : a))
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

function finderBody(r: Reading<XcEstimate>, fromName: string | false | undefined, origin: NamedStanding | null) {
  if (!feed().online) return tileBlank(...BLANKS.offline!);
  if (r.state === 'loading')
    return (
      <div class="picture-wait">
        <Loading label="Finding XC routes" />
      </div>
    );
  if (r.state === 'blank') return tileBlank(...(BLANKS[r.why] ?? ['off', 'Not loaded', 'retry']));
  const fmt = format();
  const c = origin ? feed().clock(origin) : clockNow();
  const { controlled, routes } = r.value;
  if (!routes.length) return tileBlank(...unflyableBlank(r.value, fmt, c, S.above || Boolean(origin?.isTow)));
  const active = isActiveEstimate(r.value);
  const { clock, wind, units } = fmt;
  const rowOf = (m: XcMode, task: XcTask | undefined, rank: number) => {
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
      </button>
    );
  };
  const choices = XC_MODES_LIST.map(m => [m, choicesOf(r.value, m)] as const);
  return [
    ...choices.map(([m, [best]]) => rowOf(m, best, 0)),
    ...choices.flatMap(([m, [, ...others]]) => others.map((task, i) => rowOf(m, task, i + 1)))
  ];
}

const INCLUDE = 'Include controlled airspace';
export function XcFinder() {
  const [origin, inView] = xcOrigin();
  const rows = useRef<HTMLDivElement>(null);
  /* A wide screen scrolls the whole pane, and with it the verdict. */
  useEffect(() => {
    if (!isWide()) rows.current?.querySelector('.xc-task[aria-pressed="true"]')?.scrollIntoView({ block: 'nearest' });
  }, []);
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
      {finderBody(origin ? xcEstimate(origin) : LOADING, !inView && origin?.name, origin)}
    </div>
  );
}
