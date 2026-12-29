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
  type XcPolar,
  type XcTask,
  type XcUnflyable
} from '@av/feed';
import { isSendable, latLon, MAX_LENGTH_M, MAX_POINTS, ROUTE_SPEEDS, routeLine, type Pos } from '@av/pilot';
import { clamp } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Blank, Icon, Loading, Segments } from '@av/ui';
import { placeNow } from '../core/bars.ts';
import { clockNow, msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { routeRun, stableOrigin } from '../core/forecast.ts';
import { format } from '../core/format.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { activeSchedule, isSameLine, keptRoute, showLine } from '../core/routes.ts';
import { define, named, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { assign, ownSpeed, S } from '../core/state.ts';
import { dayOf, exactHour } from '../core/time.ts';
import { remember, UNDO } from './commands.ts';
import { forgetDays } from './days.ts';
import { reliefOf } from './flight.ts';

const XC_WINGS: readonly { readonly value: XcPolar; readonly show: string }[] = [
  { value: 'pg-club', show: 'Club' },
  { value: 'pg-sport', show: 'Sport' },
  { value: 'pg-comp', show: 'Comp' },
  { value: 'hang-glider', show: 'HG' }
];
const MODE_META: Readonly<Record<XcMode, { readonly glyph: string; readonly name: string }>> = {
  fai: { glyph: 'Δ', name: 'FAI triangle' },
  flat: { glyph: '▽', name: 'Flat triangle' },
  oar: { glyph: '⇄', name: 'Out & return' },
  open: { glyph: '→', name: 'Open distance' }
};
const UNFLYABLE: Readonly<Record<XcUnflyable, { readonly icon: IconName; readonly label: string }>> = {
  hazard: { icon: 'hazard', label: 'Hazard at start' },
  unavailable: { icon: 'help', label: 'No XC task' },
  'no-lift': { icon: 'sink', label: 'No lift' },
  'outside-domain': { icon: 'globe', label: 'Outside coverage' },
  'no-daylight': { icon: 'moon', label: 'Night' }
};

type OriginResult = { readonly ready: false } | { readonly ready: true; readonly origin: Standing };
function withGround(at: Pos): OriginResult {
  const relief = reliefOf([at]);
  if (relief.state === 'loading') return { ready: false };
  const alt = valueOf(relief)?.at(...at) ?? undefined;
  const pos = latLon(at);
  return { ready: true, origin: alt !== undefined ? { ...pos, alt } : pos };
}
function xcOrigin(): OriginResult {
  const first = stableOrigin(S.route.points);
  if (first) {
    const launch = launchOfTurnpoint(first);
    if (launch.state === 'loading') return { ready: false };
    if (launch.state === 'ready' && launch.value) return { ready: true, origin: launch.value };
    return withGround(first);
  }
  const place = placeNow();
  if (place.state === 'loading') return { ready: false };
  if (place.state === 'ready' && place.value) return { ready: true, origin: place.value };
  return withGround([S.map.x, S.map.y]);
}

interface Anchor {
  readonly originKey: string;
  readonly queryMs: number;
  appliedStartMs: number | null;
}
let anchor: Anchor | null = null;
const originKeyOf = ({ lat, lon }: Standing): string => `${lat.toFixed(4)},${lon.toFixed(4)}`;

function xcEstimateNow(): Reading<XcEstimate> {
  const originRes = xcOrigin();
  if (!originRes.ready) return LOADING;
  const { origin } = originRes;
  const originKey = originKeyOf(origin);
  const nowMs = msOf(S.t);
  const sameTime =
    anchor !== null &&
    (Math.abs(nowMs - anchor.queryMs) < 60_000 ||
      (S.route.suggestedMode !== null &&
        anchor.appliedStartMs !== null &&
        Math.abs(nowMs - anchor.appliedStartMs) < 60_000));
  if (!anchor || anchor.originKey !== originKey || !sameTime) {
    anchor = { originKey, queryMs: nowMs, appliedStartMs: null };
  }
  return feed().xcRoutes(origin, anchor.queryMs, S.xc.polar, chosen());
}

const scheduleOf = (estimate: XcEstimate, task: XcTask, points: readonly Pos[]) => {
  const { legSpeeds, launchDwellS, startMs } = task;
  const { model, cycle, buildId } = estimate.from;
  if (
    points.length < 2 ||
    !buildId ||
    legSpeeds?.length !== points.length - 1 ||
    !legSpeeds.every(v => Number.isFinite(v) && v > 0)
  ) {
    return { legSpeeds: null, launchDwellS: 0, scheduledStartMs: null, scheduledRun: null, scheduledPolar: null };
  }
  return {
    legSpeeds,
    launchDwellS: launchDwellS ?? 0,
    scheduledStartMs: startMs,
    scheduledRun: { model, cycle, buildId },
    scheduledPolar: estimate.polar
  };
};

function applyTask(estimate: XcEstimate, task: XcTask): void {
  const points = routeLine(task.turnpoints.map(tp => tp.at));
  if (!isSendable(points)) {
    toast('route', `At most ${MAX_POINTS} turnpoints, ${format().distance(MAX_LENGTH_M)}`);
    return;
  }
  const own = ownSpeed(S);
  const isLost =
    S.route.points.length > 1 &&
    S.route.suggestedMode === null &&
    !keptRoute(S.route.points) &&
    !isSameLine(points, S.route.points);
  remember(undefined, { t: S.t });
  assign(S.route, {
    points,
    along: null,
    selected: null,
    drawing: false,
    own,
    speed: clamp(task.averageSpeedMps, ...ROUTE_SPEEDS),
    overGround: true,
    ...scheduleOf(estimate, task, points),
    suggestedMode: task.mode
  });
  const clock = clockNow();
  const clamped = exactHour(clock, task.startMs);
  const raw = clock.t(task.startMs);
  S.t = Math.abs(msOf(clamped) - task.startMs) >= 60_000 && dayOf(raw) >= 0 && dayOf(raw) < DAYS ? raw : clamped;
  if (anchor) anchor.appliedStartMs = task.startMs;
  forgetDays();
  showLine();
  if (isLost) toast('route', 'Route replaced', UNDO);
  if (!isWide()) S.page = null;
}

define({
  'route-xc'(raw) {
    const mode = named(XC_MODES_LIST, raw);
    const estimate = valueOf(xcEstimateNow());
    const task = estimate?.routes.find(route => route.mode === mode);
    if (estimate && task) applyTask(estimate, task);
  }
});

const taskNote = (task: XcTask): { readonly icon: IconName; readonly text: string } | null => {
  if (task.domainClipped) return { icon: 'globe', text: 'Model edge' };
  return task.robustLate30m ? null : { icon: 'clock', text: 'Tight window' };
};
interface TaskRowProps {
  readonly task: XcTask | undefined;
  readonly mode: XcMode;
  readonly active: boolean;
}
function TaskRow({ task, mode, active }: TaskRowProps) {
  const { glyph, name } = MODE_META[mode];
  if (!task) {
    return (
      <button class="xc-task" disabled aria-label={`${name}, unavailable`}>
        <span>
          <b>
            <span aria-hidden="true">{glyph}</span> {name}
          </b>
        </span>
        <span aria-hidden="true">—</span>
      </button>
    );
  }
  const { clock, distance, wind, units } = format();
  const c = clockNow();
  const dist = distance(task.metres);
  const sub = `${clock(c.t(task.startMs))}–${clock(c.t(task.arrivalMs))} · ${wind(task.averageSpeedMps)} ${units.wind}`;
  const note = taskNote(task);
  const isApplied =
    active &&
    (!S.route.suggestedMode || S.route.suggestedMode === mode) &&
    isSameLine(
      S.route.points,
      task.turnpoints.map(tp => tp.at)
    );
  const label = [name, dist, sub, note?.text].filter(Boolean).join(', ');
  return (
    <button class="xc-task" data-act={`route-xc:${mode}`} aria-pressed={isApplied} aria-label={label}>
      <span>
        <b>
          <span aria-hidden="true">{glyph}</span> {name}
        </b>
        <small>{sub}</small>
      </span>
      <span>
        <strong>{dist}</strong>
        {note && (
          <small>
            <Icon id={note.icon} size="xs" /> {note.text}
          </small>
        )}
      </span>
    </button>
  );
}

function FinderBody({ reading }: { readonly reading: Reading<XcEstimate> }) {
  if (reading.state === 'loading') {
    return (
      <div class="picture-wait">
        <Loading label="Finding XC routes" />
      </div>
    );
  }
  if (reading.state === 'blank') {
    if (reading.why === 'offline')
      return (
        <div class="wave-blank">
          <Blank size="tile" icon="nosignal" label="No signal" retry="retry" />
        </div>
      );
    if (reading.why === 'outside' || reading.why === 'unserved')
      return (
        <div class="wave-blank">
          <Blank size="tile" icon="help" label="No data" />
        </div>
      );
    return (
      <div class="wave-blank">
        <Blank size="tile" icon="off" label="Not loaded" retry="retry" />
      </div>
    );
  }
  const { from, polar, routes, unflyableReason } = reading.value;
  if (!routes.length) {
    const empty = (unflyableReason && UNFLYABLE[unflyableReason]) ?? { icon: 'help' as const, label: 'No XC task' };
    return (
      <div class="wave-blank">
        <Blank size="tile" icon={empty.icon} label={empty.label} />
      </div>
    );
  }
  const schedule = activeSchedule(S.route, msOf(S.t), routeRun(), S.model);
  const active =
    !!schedule &&
    schedule.polar === polar &&
    schedule.model === from.model &&
    schedule.cycle === from.cycle &&
    schedule.buildId === from.buildId;
  const byMode = new Map(routes.map(route => [route.mode, route]));
  return (
    <>
      {XC_MODES_LIST.map(mode => (
        <TaskRow key={mode} mode={mode} active={active} task={byMode.get(mode)} />
      ))}
    </>
  );
}

export function XcFinder() {
  const reading = xcEstimateNow();
  return (
    <div class="rows" data-scroll>
      <div class="xc-wing">
        <Segments act="xc-polar:" label="Wing class" value={S.xc.polar} options={XC_WINGS} />
      </div>
      <FinderBody reading={reading} />
    </div>
  );
}
