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
  type XcUnflyable,
  type XcWindow
} from '@av/feed';
import { boxOf, GROUND_CELL, latLon, ROUTE_SPEEDS, routeLine, type Pos } from '@av/pilot';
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
const UNFLYABLE: Readonly<Record<XcUnflyable, readonly [IconName, string]>> = {
  hazard: ['hazard', 'Hazard at start'],
  unavailable: ['help', 'No XC task'],
  'no-lift': ['sink', 'No lift'],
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

const tileBlank = (icon: IconName, label: string, retry?: string) => (
  <div class="wave-blank">
    <Blank size="tile" icon={icon} label={label} {...(retry && { retry })} />
  </div>
);

function finderBody(r: Reading<XcEstimate>) {
  if (r.state === 'loading')
    return (
      <div class="picture-wait">
        <Loading label="Finding XC routes" />
      </div>
    );
  if (r.state === 'blank') return tileBlank(...(BLANKS[r.why] ?? ['off', 'Not loaded', 'retry']));
  const { from, polar, controlled, routes, unflyableReason: why } = r.value;
  if (!routes.length) return tileBlank(...((why && UNFLYABLE[why]) ?? UNFLYABLE.unavailable));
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
