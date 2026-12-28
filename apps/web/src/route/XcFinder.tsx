/** Lazy XC route finder page (`fai`, `flat`, `oar`, `open`) in the Route pane. */
import {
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
import { isSendable, latLon, ROUTE_SPEEDS } from '@av/pilot';
import { clamp } from '@av/sky/math';
import type { IconName } from '@av/tokens/icons';
import { Blank, Loading, Segments } from '@av/ui';
import { placeNow } from '../core/bars.ts';
import { clockNow, msOf } from '../core/clock.ts';
import { chosen, feed } from '../core/feed.ts';
import { format } from '../core/format.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { isSameLine, keptRoute, showLine } from '../core/routes.ts';
import { define, named, toast } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { assign, ownSpeed, S } from '../core/state.ts';
import { exactHour } from '../core/time.ts';
import { remember, UNDO } from './commands.ts';
import { forgetDays } from './days.ts';
import { reliefOf } from './flight.ts';

const MILE = 1609.344;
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
function xcOrigin(): OriginResult {
  const first = S.route.points[0];
  if (first) {
    const launch = launchOfTurnpoint(first);
    if (launch.state === 'loading') return { ready: false };
    if (launch.state === 'ready' && launch.value) return { ready: true, origin: launch.value };
    const relief = reliefOf([first]);
    if (relief.state === 'loading') return { ready: false };
    const alt = valueOf(relief)?.at(...first) ?? undefined;
    const pos = latLon(first);
    return { ready: true, origin: alt !== undefined ? { ...pos, alt } : pos };
  }
  const place = placeNow();
  if (place.state === 'loading') return { ready: false };
  if (place.state === 'ready' && place.value) return { ready: true, origin: place.value };
  return { ready: true, origin: latLon([S.map.x, S.map.y]) };
}

interface Anchor {
  readonly originKey: string;
  readonly polar: XcPolar;
  readonly model: string | null;
  readonly queryMs: number;
  appliedStartMs: number | null;
}
let anchor: Anchor | null = null;
const originKeyOf = ({ lat, lon, alt }: Standing): string =>
  `${lat.toFixed(4)},${lon.toFixed(4)},${alt !== undefined ? Math.round(alt) : ''}`;

function xcEstimateNow(): Reading<XcEstimate> {
  const originRes = xcOrigin();
  if (!originRes.ready) return LOADING;
  const { origin } = originRes;
  const originKey = originKeyOf(origin);
  const nowMs = msOf(S.t);
  const sameTime =
    anchor !== null &&
    (Math.abs(nowMs - anchor.queryMs) < 60_000 ||
      (anchor.appliedStartMs !== null && Math.abs(nowMs - anchor.appliedStartMs) < 60_000));
  if (
    !anchor ||
    anchor.originKey !== originKey ||
    anchor.polar !== S.xc.polar ||
    anchor.model !== S.model ||
    !sameTime
  ) {
    anchor = { originKey, polar: S.xc.polar, model: S.model, queryMs: nowMs, appliedStartMs: null };
  }
  return feed().xcRoutes(origin, anchor.queryMs, S.xc.polar, chosen());
}

function applyTask(estimate: XcEstimate, task: XcTask): void {
  const points = task.turnpoints.map(tp => tp.at);
  if (!isSendable(points)) return;
  const own = ownSpeed(S);
  const isLost =
    S.route.points.length > 1 &&
    S.route.suggestedMode === null &&
    !keptRoute(S.route.points) &&
    !isSameLine(points, S.route.points);
  remember(undefined, { t: S.t, polar: S.xc.polar });
  assign(S.route, {
    points,
    along: null,
    selected: null,
    drawing: false,
    own,
    speed: clamp(task.averageSpeedMps, ...ROUTE_SPEEDS),
    overGround: true,
    legSpeeds: task.legSpeeds ?? null,
    launchDwellS: task.launchDwellS ?? 0,
    scheduledStartMs: task.startMs,
    scheduledRun: { model: estimate.from.model, cycle: estimate.from.cycle },
    scheduledPolar: estimate.polar,
    suggestedMode: task.mode
  });
  S.t = exactHour(clockNow(), task.startMs);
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

function TaskRow({ task, mode }: { readonly task: XcTask | undefined; readonly mode: XcMode }) {
  const { glyph, name } = MODE_META[mode];
  if (!task) {
    return (
      <button class="xc-task" disabled>
        <span>
          <b>{`${glyph} ${name}`}</b>
        </span>
        <span>—</span>
      </button>
    );
  }
  const { clock, wind, units } = format();
  const c = clockNow();
  const distUnit = units.distance === 'mi' ? MILE : 1000;
  const dist = `${Math.round(task.metres / distUnit)} ${units.distance}`;
  const dwellMin = task.launchDwellS && task.launchDwellS >= 60 ? Math.round(task.launchDwellS / 60) : 0;
  const sub = `${clock(c.t(task.startMs))}–${clock(c.t(task.arrivalMs))} · ${wind(task.averageSpeedMps)} ${units.wind}${dwellMin ? ` · +${dwellMin} min` : ''}`;
  const isApplied =
    S.route.suggestedMode === mode &&
    S.route.scheduledStartMs === task.startMs &&
    S.route.scheduledPolar === S.xc.polar;
  return (
    <button
      class="xc-task"
      data-act={`route-xc:${mode}`}
      aria-pressed={isApplied}
      aria-label={`${name}, ${dist}, ${Math.round(task.xcPoints)} points, ${sub}`}
    >
      <span>
        <b>{`${glyph} ${name}`}</b>
        <small>{sub}</small>
      </span>
      <span>
        <strong>{dist}</strong>
        <small>{Math.round(task.xcPoints)} pt</small>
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
          <Blank size="tile" icon="nosignal" label="No signal" />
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
  const { routes, unflyableReason } = reading.value;
  if (!routes.length) {
    const empty = (unflyableReason && UNFLYABLE[unflyableReason]) ?? { icon: 'help' as const, label: 'No XC task' };
    return (
      <div class="wave-blank">
        <Blank size="tile" icon={empty.icon} label={empty.label} />
      </div>
    );
  }
  const byMode = new Map(routes.map(route => [route.mode, route]));
  return (
    <div class="rows">
      {XC_MODES_LIST.map(mode => (
        <TaskRow key={mode} mode={mode} task={byMode.get(mode)} />
      ))}
    </div>
  );
}

export function XcFinder() {
  const reading = xcEstimateNow();
  return (
    <>
      <div class="xc-wing">
        <Segments act="xc-polar:" label="Wing class" value={S.xc.polar} options={XC_WINGS} />
      </div>
      <FinderBody reading={reading} />
    </>
  );
}
