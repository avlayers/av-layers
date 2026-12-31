import { DAY_MS, MINUTE_MS } from '@av/contracts/time';
import { resolvedWindUnit, shortTimeZoneNameAt, timeZoneOffsetMinutesAt, type DisplayUnits, type PinnedBuild, type WindSpeedUnit } from '@av/client';
import type { XcPolarId, XcRouteMode } from '@av/contracts/layers';
import { KPH_PER_MPS, METRES_PER_MILE } from '@av/contracts/units';
import type { RouteEstimateResponse, XcWindowMode } from '@av/contracts/xc-route';
import type { WindgramTheme } from '@av/windgram';
import type { ComponentChildren } from 'preact';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import type { PackState } from '../../app/pack-wiring';
import { openRouteSnowglobe, syncRouteSnowglobe } from '../../app/snowglobe-state';
import { offlineFixture } from '../../app/services';
import { cardHour } from '../point/point-card';
import { FINE_MEDIA } from '../../platform/layout';
import { online } from '../../platform/network';
import { attachSheetDrag } from '../../shell/sheet-drag';
import { SHEET_FAR_PX } from '../../shell/gesture-tokens';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import { shareLink } from '../navigation/share-link';
import { cumulativeM, flightMs, TASK_FORMATS, type TaskFormat, type SpeedMode, type Turnpoint } from '@av/client/route/model';
import { roughArrival } from '@av/contracts/route-limits';
import { groundArrivalRangeMs, type Condition, type Verdict } from '@av/client/route/reading';
import type { SensitivityId, SensitivityScenario } from '@av/client/route/sensitivity';
import { distanceText } from '../../ui/distance';
import { CONDITION_COLOUR } from './route-colour';
import { arrivalCoverage, clockText, coarseClockText, RouteProfileChart, type RouteProfile } from './route-profile';
import type { Waypoint } from './route-export';
import type { RecentRoute } from './route-types';
import type { WaveTransect } from './wave-transect';
import type { routeSuggestions } from './route-suggestions';
import { knownHazard, verdictBadge } from './route-verdict';

/** Route cross-section mode: XC thermal/flight profile or fixed-hour Wave transect. */
export type RouteMode = 'xc' | 'wave';

/** How much of the strip shows: the head, the head and the profile, or a taller profile. */
export type Sheet = 'peek' | 'half' | 'full';
const CHECK_CLEARANCE = 'Check clearance';
const SHEET_WORD: Readonly<Record<Sheet, string>> = { full: 'large', half: 'small', peek: 'hidden' };

export interface RouteActions {
  undo(): void;
  /** Reads the route again after a read lost tiles. */
  retry(): void;
  draw(): void;
  add(): void;
  recent(): readonly RecentRoute[];
  openRecent(route: RecentRoute): void;
  closeLoop(): void;
  reverse(): void;
  clear(): void;
  fit(): void;
  /** Sets the cruise speed, km/h. */
  speed(kmh: number): void;
  /** Switches between still-air (`'air'`) and achieved ground-average (`'ground'`) speed modes. */
  speedMode?(mode: SpeedMode): void;
  scrub(atM: number | null, scenarioFrame?: string | null): void;
  /** The 3D view's playhead: the map's hour follows its clock. */
  fly(atM: number | null, timeMs?: number | null): void;
  sheet(next: Sheet): void;
  /** Switches between XC and Wave cross-section modes. */
  mode?(next: RouteMode): void;
  /** Starts the route at frame `id`. */
  startAt(id: string): void;
  /** Steps departure time by `deltaMin` minutes (e.g. `±15`). */
  stepStart?(deltaMin: number): void;
  /** Shifts an out-of-horizon departure to `ms` on `frame` after explicit pilot confirmation. */
  shiftDeparture(ms: number, frame: string): void;
  /** Applies a suggested XC task shape (`fai`, `flat`, `oar`, `open`). */
  pickSuggested?(mode: XcRouteMode): void;
  /** Re-runs automatic XC task suggestion from the current start turnpoint. */
  suggestNow?(): void;
  /** Selects the aircraft wing polar used for XC task suggestions. */
  polar?(id: XcPolarId): void;
  /** Selects the departure window (`'hour'` or `'day'`) for XC task suggestions. */
  xcStart?(mode: XcWindowMode): void;
  toggleControlled?(): void;
  close(): void;
  hint(text: string): void;
  /** Canonical share URL for the open route (`routeFit=1`). */
  shareUrl?(): string;
  /** Shares the open route (system share sheet or clipboard fallback). */
  share?(summary?: { readonly startName?: string; readonly distance?: string }): void;
  /** Keeps or drops the route's offline pack. */
  setOffline?(on: boolean): void;
  /** Retries offline downloads that stopped short. */
  retryOffline?(): void;
  /** Export points, null when a task lacks heights, undefined after an edit supersedes the read. */
  waypoints(task: boolean): Promise<Waypoint[] | null | undefined>;
}

interface StripProps {
  readonly points: readonly Turnpoint[];
  readonly profile: RouteProfile | null;
  readonly verdict: Verdict | null;
  /** The profile answers the route, start, speed and build on screen; its verdict and times show only then. */
  readonly current: boolean;
  /** The turnpoint heights a task needs could not be read: .xctsk, CUP and XCTrack are off. */
  readonly taskBlocked: boolean;
  readonly taskHeights?: readonly number[];
  readonly loading: boolean;
  readonly expired?: boolean;
  readonly speedKmh: number;
  readonly speedMode?: SpeedMode;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  /** Airspace along the route on the chart: the map's airspace switch. */
  readonly airspace: boolean;
  readonly timeZone: string;
  /** True when the route's timezone lookup failed and fell back to UTC. */
  readonly timeZoneFallback?: boolean;
  readonly drawing: boolean;
  /** Add mode: the aim is over the map. */
  readonly adding: boolean;
  /** Unedited first-run seed line: highlights the `+` Add tool until first edit. */
  readonly firstRun?: boolean;
  readonly canUndo: boolean;
  readonly sheet: Sheet;
  readonly hours: Hours;
  readonly selectedFrame: string | null;
  /** Synchronous in-memory sensitivity scenarios (`+30m`, `+60m`, `−5 km/h`) for the expanded sheet. */
  readonly sensitivity?: readonly SensitivityScenario[] | null;
  readonly canStepEarlier?: boolean;
  readonly canStepLater?: boolean;
  /** The worst condition from each start hour, or null while it loads. */
  readonly hourConditions: readonly { condition: Condition; hazard: boolean }[] | null;
  /** The hour colours are for the route before the last edit; a new read is under way. */
  readonly hoursStale: boolean;
  /** Whether the browser supports offline packs, whether route Offline is switched on, whether the route fits a pack, and its pack state. */
  readonly offlineSupported?: boolean;
  readonly offline?: boolean;
  readonly packable?: boolean;
  readonly offlinePack?: PackState | null;
  /** The last read lost forecast or terrain tiles: the head offers to read again. */
  readonly failed?: 'forecast' | 'terrain' | null;
  /** True when the active forecast manifest came from device storage. */
  readonly fromDevice?: boolean;
  /** Set when offline route data is missing past a held pack's capped route horizon (days held). */
  readonly offlineRouteDays?: number | null;
  /** Coarsest scheduled frame cadence (hours) spanned by the route's samples; shown when > 1. */
  readonly stepHours?: number;
  /** Set when the asked departure lies outside the selected model's forecast horizon. */
  readonly outOfHorizon?: { readonly askedMs: number; readonly suggested: { readonly frame: string; readonly ms: number } } | null;
  readonly mode?: RouteMode;
  readonly waveAvailable?: boolean;
  readonly wave?: { readonly build: PinnedBuild | null; readonly frameId: string | null; readonly baseUrl: string };
  readonly estimate?: RouteEstimateResponse | null;
  readonly suggesting?: boolean;
  readonly xc?: typeof routeSuggestions | null;
  readonly suggestedMode?: XcRouteMode | null;
  readonly xcPolar?: XcPolarId;
  readonly xcStart?: XcWindowMode;
  readonly controlled?: boolean;
  readonly routeControlled?: boolean;
  readonly actions: RouteActions;
}

interface Hours {
  readonly day: string | null;
  readonly days: readonly { key: string; weekday: number; frame: string }[];
  readonly hours: readonly { frame: string; hour: number; minute: number }[];
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];

/** Short local date (`Apr 3`) on the clock of `timeZone`. */
function shortDate(ms: number, timeZone: string): string {
  const clock = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * MINUTE_MS);
  return `${MONTHS[clock.getUTCMonth()]} ${clock.getUTCDate()}`;
}

/** A task carries every turnpoint's height. */
const NEED_HEIGHT: ReadonlySet<TaskFormat> = new Set(['xctsk', 'cup']);
const NO_HEIGHTS = 'No ground heights';
const EXPORT_FAILED = 'Export unavailable';
const KM_PER_MILE = METRES_PER_MILE / 1000;
const speedText = (kmh: number, units: DisplayUnits) => resolvedWindUnit(units) === 'mph' ? `${Math.round(kmh / KM_PER_MILE)} mph` : `${kmh} km/h`;

function formatArrival(startAt: number, durMs: number, mode: SpeedMode, timeZone: string, roughMark: boolean, coarse: boolean): string {
  if (!Number.isFinite(durMs)) return '—';
  const fmt = (ms: number) => (coarse ? coarseClockText : clockText)(ms, timeZone, startAt);
  const pre = !coarse && roughMark ? '≈' : '';
  if (mode === 'ground') {
    const [earlyMs, lateMs] = groundArrivalRangeMs(startAt, durMs);
    const early = fmt(earlyMs), late = fmt(lateMs);
    if (early === late) return `${pre}${early}`;
    return `${pre}${early}–${coarse ? late.replace('≈', '') : late}`;
  }
  return `${pre}${fmt(startAt + durMs)}`;
}

/** Copies the turnpoints as "lat, lon" lines for pasting elsewhere. */
function copyCoordinates(points: readonly Turnpoint[], actions: RouteActions): void {
  const text = points.map(point => `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}${point.name ? ` ${point.name}` : ''}`).join('\n');
  void navigator.clipboard?.writeText(text).then(() => actions.hint('Coordinates copied'), () => actions.hint('Couldn\'t copy'));
}

/**
 * The planner's sheet: a grip, the head (distance, times, verdict, Undo, close), the profile at the height the pilot
 * picked, and the tools pinned at its foot. Resizing grows the sheet upward, so no tool moves.
 */
export function RouteStrip(props: StripProps) {
  const { profile, units, actions, sheet } = props;
  const fresh = props.current && profile && profile.points === props.points ? profile : null;
  const checking = props.loading || !!fresh?.pending;
  // Geometry follows edits immediately; times and verdict wait for the current request.
  const length = useMemo(() => props.points.length > 1 ? cumulativeM(props.points).at(-1) ?? null : null, [props.points]);
  const { unforecast, unknownEnd } = arrivalCoverage(fresh, props.failed === 'forecast', length ?? 0);
  const blocked = !!fresh && !fresh.pending && (fresh.blockedAtM != null || fresh.legSpeedMps.includes(null));
  const rough = !unknownEnd && !blocked && roughArrival(unforecast, length ?? 0);
  const coarse = (props.stepHours ?? 1) > 1;
  const speedMode: SpeedMode = fresh?.speedMode ?? props.speedMode ?? 'air';
  const durationMs = fresh && !checking ? flightMs(fresh.cumulative, length ?? 0, fresh.speedMps, fresh.legSpeedMps, fresh.speedSpans, fresh.launchDwellMs) : NaN;
  const [start, end] = fresh ? [cardHour(fresh.startMs, props.timeZone), checking ? '…' : unknownEnd || blocked ? '—'
    : formatArrival(fresh.startMs, durationMs, speedMode, props.timeZone, rough, coarse)] : ['', ''];
  const tzAbbr = fresh ? shortTimeZoneNameAt(fresh.startMs, props.timeZone) : '';
  const tzTitle = props.timeZoneFallback ? 'Timezone unavailable — showing UTC' : `Route start time zone (${props.timeZone})`;
  const timesTitle = unforecast && (rough || unknownEnd) ? `Start → arrival (${rough ? '≈: ' : ''}no forecast for ${distanceText(unforecast, units)} of it)` : 'Start → arrival';
  const offlineForecast = props.failed === 'forecast' && (Boolean(props.fromDevice) || !online.value);
  const offlineRouteLabel = props.offlineRouteDays != null && props.offlineRouteDays > 0
    ? `Offline · Route ${props.offlineRouteDays} d`
    : 'Not stored offline';
  const retryLabel = props.failed === 'forecast'
    ? (offlineForecast ? offlineRouteLabel : 'Forecast didn\'t load: retry')
    : 'Terrain didn\'t load: retry';
  const offlineEmpty = Boolean(fresh && !checking && offlineForecast && fresh.values.length > 0 && fresh.values.every(value => value === null));
  // A read that failed withholds non-hazard verdicts behind ↻, while keeping known hazards visible.
  const shown = props.failed === 'terrain' && props.verdict?.kind === 'ceiling' ? { kind: 'unchecked' as const, m: null } : props.verdict;
  const badge = fresh && shown && ((!checking && props.failed !== 'forecast') || knownHazard(shown)) ? verdictBadge(shown, units) : null;
  const ooh = props.outOfHorizon ?? null;
  const oohStamp = (ms: number) => {
    const d = shortDate(ms, props.timeZone), c = cardHour(ms, props.timeZone), z = shortTimeZoneNameAt(ms, props.timeZone);
    return [d, `${d} ${c}`, `${d} ${c}${z ? ` ${z}` : ''}`] as const;
  };
  const [askedDate, , askedLabel] = ooh ? oohStamp(ooh.askedMs) : ['', '', ''];
  const [, suggestedShort, suggestedLabel] = ooh ? oohStamp(ooh.suggested.ms) : ['', '', ''];
  // The last open height, so the head's tap brings back what the pilot chose.
  const opened = useRef<Sheet>(sheet === 'peek' ? 'half' : sheet);
  // Keep the row mounted through rechecks, withholding the previous verdicts.
  const liveSensitivity = fresh && !checking && (props.sensitivity || props.canStepEarlier || props.canStepLater);
  const lastSensitivity = useRef<RouteProfile | null>(null);
  if (liveSensitivity) lastSensitivity.current = fresh;
  else if (!checking || ooh || lastSensitivity.current?.points !== props.points) lastSensitivity.current = null;
  const shownSensitivity = lastSensitivity.current;
  // Recent routes are read and named only while ⋯ is open.
  const [menuOpen, setMenuOpen] = useState(false);
  const mode: RouteMode = props.mode === 'wave' && props.waveAvailable ? 'wave' : 'xc';
  const showWave = mode === 'wave' && sheet !== 'peek';
  const [WaveComp, setWaveComp] = useState<typeof WaveTransect | null>(null);
  const { xc } = props;
  const [waveLoadFailed, setWaveLoadFailed] = useState(false);
  const [waveRetry, setWaveRetry] = useState(0);
  const loadWave = showWave && !WaveComp && online.value;
  useEffect(() => {
    if (!loadWave) return;
    let active = true;
    setWaveLoadFailed(false);
    void import('./wave-transect')
      .then(mod => { if (active) setWaveComp(() => mod.WaveTransect); })
      .catch(() => { if (active) setWaveLoadFailed(true); });
    return () => { active = false; };
  }, [loadWave, waveRetry]);
  if (sheet !== 'peek') opened.current = sheet;
  const toggleSheet = () => actions.sheet(sheet === 'peek' ? opened.current : 'peek');
  const toggleTitle = `${sheet === 'peek' ? 'Show' : 'Hide'} the profile`;
  const stripRef = useRef<HTMLElement>(null);
  const sheetRef = useRef(sheet);
  sheetRef.current = sheet;
  const globeSpec = useMemo(() => offlineFixture || checking || props.points.length < 2 ? null : ({
    points: props.points,
    cumulative: fresh?.cumulative,
    startMs: fresh?.startMs,
    speedMps: fresh?.speedMps ?? props.speedKmh / KPH_PER_MPS,
    legSpeedMps: fresh?.legSpeedMps,
    speedSpans: fresh?.speedSpans,
    blockedAtM: fresh?.blockedAtM ?? null,
    scrub: actions.fly,
    profile: fresh,
    timeZone: props.timeZone,
    units
  }), [props.points, props.speedKmh, fresh, checking, actions.fly, props.timeZone, units]);
  // An open 3D view keeps the last route while the forecast is checked again.
  const hasRoute = props.points.length > 1;
  useEffect(() => { if (globeSpec || !hasRoute) syncRouteSnowglobe(globeSpec); }, [globeSpec, hasRoute]);
  useEffect(() => () => syncRouteSnowglobe(null), []);
  useEffect(() => {
    const el = stripRef.current;
    if (!el) return;
    return attachSheetDrag(el, {
      handleSelector: '.route-grip, .route-head',
      enabled: () => !(el.ownerDocument.defaultView?.matchMedia?.('(max-height: 560px) and (orientation: landscape)').matches ?? false),
      canStepUp: () => sheetRef.current !== 'full',
      canStepDown: () => sheetRef.current !== 'peek',
      farPx: SHEET_FAR_PX,
      onStep: (dir, steps) => stepSheet(sheetRef.current, dir === 'up' ? steps : -steps, actions.sheet)
    });
  }, [actions]);
  const drawLabel = props.drawing ? 'Stop drawing' : 'Draw', drawGlyph = props.drawing ? 'close' : 'draw', drawSize = props.drawing ? 14 : 18;
  return (
    <section ref={stripRef} id="route-strip" class="route-strip glass" aria-label="Route" data-sheet={sheet}>
      <Grip sheet={sheet} opened={opened.current} onSheet={actions.sheet} />
      {/* The answer rides the sheet's top edge with Undo and Close; the tools keep to its foot, so none moves as it grows. */}
      <header class="route-head">
        <button type="button" class="route-summary" aria-expanded={sheet !== 'peek'} aria-controls="route-profile"
          aria-label={`${toggleTitle}: ${length === null ? 'loading' : distanceText(length, units)}${start ? `, ${start} to ${checking ? 'loading' : unknownEnd ? 'unknown' : `${rough ? 'about ' : ''}${end.replaceAll('≈', '')}`}${tzAbbr ? ` ${tzAbbr}` : ''}${props.timeZoneFallback ? ' (UTC fallback)' : ''}` : ''}${badge ? `, ${badge.label}` : ''}${ooh ? `, ${askedLabel} outside coverage` : ''}`}
          title={toggleTitle} onClick={toggleSheet}>
          <span class="route-stat">
            <span class="route-distance">{length === null ? '…' : distanceText(length, units)}</span>
            <i class="route-chevron" aria-hidden="true" />
            {/* The badge carries no words at rest: a mouse reads them in its title, and a tap shows them as a hint
                instead of toggling the sheet (the rest of the head still does, and keys reach the head's label). */}
            {badge ? <span class="route-verdict" data-tone={badge.tone} title={badge.label} style={badge.tone === 'good' ? { '--swatch-bg': CONDITION_COLOUR.good } : undefined}
              onClick={event => { event.stopPropagation(); actions.hint(badge.label); }}><Glyph id={badge.glyph} width={16} height={16} />{badge.figure}</span> : null}
            {!badge && ooh ? <span class="route-verdict" data-tone="warn" title={`${askedLabel} outside coverage`}><Glyph id="warn" width={16} height={16} />{askedDate}</span> : null}
          </span>
          <span class="route-when">
            {start ? <span class="route-times" title={timesTitle}>{`${start} → `}{end}{tzAbbr ? <span class="route-tz" data-fallback={props.timeZoneFallback ? '' : undefined} title={tzTitle}>{tzAbbr}</span> : null}</span> : null}
            {fresh && (props.stepHours ?? 0) > 1 ? <span class="route-step" title={`${props.stepHours}-hourly frames`}>{`${props.stepHours}h step`}</span> : null}
          </span>
        </button>
        {ooh ? <button type="button" class="route-shift" aria-label={`Switch to ${suggestedLabel}`} title={`Switch to ${suggestedLabel}`} onClick={() => actions.shiftDeparture(ooh.suggested.ms, ooh.suggested.frame)}>{`→ ${suggestedShort}`}</button> : null}
        {props.failed && !props.loading ? <button type="button" class="route-close route-retry" data-tone="warn" aria-label={retryLabel} title={retryLabel} onClick={actions.retry}><Glyph id="retry" width={16} height={16} /></button> : null}
        <button type="button" class="route-close" aria-label="Undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z" disabled={!props.canUndo} onClick={actions.undo}><Glyph id="undo" width={16} height={16} /></button>
        <button type="button" class="route-close" aria-label="Close the route" title="Close" onClick={actions.close}><Glyph id="close" width={12} height={12} /></button>
      </header>
      {props.routeControlled ? <span class="route-verdict" data-tone="warn" role="status"><Glyph id="warn" width={14} height={14} />{CHECK_CLEARANCE}</span> : null}
      {xc && !props.drawing && !props.adding && (props.suggesting || props.estimate) ? (
        <xc.XcSuggestBar
          estimate={props.estimate ?? null}
          suggesting={props.suggesting ?? false}
          activeMode={props.suggestedMode ?? null}
          warning={props.estimate?.controlled ? CHECK_CLEARANCE : undefined}
          units={units}
          timeZone={props.timeZone}
          onPick={actions.pickSuggested}
          onRefresh={actions.suggestNow}
        />
      ) : null}
      <div id="route-profile" class="route-body" hidden={sheet === 'peek'}>
        {mode === 'wave' && props.wave ? (
          WaveComp ? <WaveComp active={showWave} {...props.wave} points={props.points} units={units} theme={props.theme} onScrub={actions.scrub} />
            : !showWave ? null : !loadWave ? <div class="route-profile wave-empty" data-empty role="status">Offline</div> : waveLoadFailed ? (
              <div class="route-profile wave-empty" data-empty role="status">
                <button type="button" class="route-ooh-action" aria-label="Retry wave view" onClick={() => setWaveRetry(r => r + 1)}>↻</button>
              </div>
            )
            : <div class="route-profile" data-empty aria-busy="true"><span class="route-progress" data-run /></div>
        ) : offlineEmpty ? (
          <div class="route-profile route-out-of-horizon" data-empty role="status">
            <span class="route-ooh-label">{offlineRouteLabel}</span>
          </div>
        ) : fresh ? <RouteProfileChart profile={fresh} units={units} theme={props.theme} airspace={sheet !== 'peek' && props.airspace} timeZone={props.timeZone} loading={props.loading} noArrival={unknownEnd} coarse={coarse} onScrub={actions.scrub} />
          : ooh ? (
            <div class="route-profile route-out-of-horizon" data-empty role="status">
              <span class="route-ooh-label">{`${askedLabel} · Outside coverage`}</span>
              <button type="button" class="route-ooh-action" onClick={() => actions.shiftDeparture(ooh.suggested.ms, ooh.suggested.frame)}>
                {`Switch to ${suggestedLabel}`}
              </button>
            </div>
          )
          : props.expired ? <div class="route-profile route-out-of-horizon" data-empty role="status">Forecast expired</div>
          : <div class="route-profile" data-empty aria-busy={props.loading}>{props.loading ? <span class="route-progress" data-run /> : null}</div>}
        {mode !== 'wave' && shownSensitivity ? (
          <SensitivityRow
            profile={shownSensitivity} open={sheet !== 'peek'} scenarios={liveSensitivity ? props.sensitivity ?? null : null} stale={!liveSensitivity}
            units={units} timeZone={props.timeZone} coarse={coarse}
            canStepEarlier={props.canStepEarlier ?? false} canStepLater={props.canStepLater ?? false}
            onStep={delta => actions.stepStart?.(delta)} onPreview={actions.scrub}
          />
        ) : null}
        <HourRow hours={props.hours} selected={props.selectedFrame} conditions={props.hourConditions} stale={props.hoursStale} onStart={actions.startAt} />
      </div>
      <footer class="route-bar">
        <span class="route-mode" role="group" aria-label="Route mode">
          <button type="button" aria-pressed={sheet !== 'peek' && mode === 'xc'} onClick={() => actions.mode ? actions.mode('xc') : toggleSheet()}>{props.waveAvailable ? 'XC' : 'Profile'}</button>
          {props.waveAvailable ? <button type="button" aria-pressed={sheet !== 'peek' && mode === 'wave'} onClick={() => actions.mode?.('wave')}>Wave</button> : null}
        </span>
        <span class="route-tools">
          <button type="button" class="route-tool route-touch" aria-label="Add turnpoints" title="Add turnpoints" aria-pressed={props.adding} data-highlight={props.firstRun && !props.adding ? '' : undefined} onClick={actions.add}><Glyph id="add-point" width={20} height={20} /></button>
          <button type="button" class="route-tool route-wide" aria-label={drawLabel} title={drawLabel} aria-pressed={props.drawing} onClick={actions.draw}><Glyph id={drawGlyph} width={drawSize} height={drawSize} /></button>
          {!offlineFixture && <button type="button" class="route-tool route-3d" aria-label="3D view" title="3D view" disabled={!globeSpec} onClick={() => { if (globeSpec) openRouteSnowglobe(globeSpec); }}>3D</button>}
          <Download start={start && `${start} ${tzAbbr}`} distance={length !== null ? distanceText(length, units) : ''} points={props.points} taskHeights={props.taskHeights} actions={actions} taskBlocked={props.taskBlocked} offlineSupported={props.offlineSupported ?? false} offline={props.offline ?? false} packable={props.packable ?? true} offlinePack={props.offlinePack ?? null} />
          <details id="route-more" class="pop route-menu" onToggle={event => setMenuOpen((event.currentTarget as HTMLDetailsElement).open)}>
            <summary class="route-tool" aria-label="More route tools" title="More"><Glyph id="ellipsis" width={18} height={18} /></summary>
            <div class="route-pop pop-body">
              <Speed kmh={props.speedKmh} mode={props.speedMode ?? 'air'} units={units} onSpeed={actions.speed} onMode={m => actions.speedMode?.(m)}>
                {xc && actions.polar ? <xc.XcWingRow xcPolar={props.xcPolar} xcStart={props.xcStart} onPolar={actions.polar} onStart={actions.xcStart} /> : null}
                <span class="route-speed-mode">
                  <button type="button" aria-pressed={props.controlled} onClick={actions.toggleControlled}>Include controlled airspace</button>
                </span>
              </Speed>
              <div class="route-grid" role="group" aria-label="Route tools">
                <Tool glyph="fit" label="Fit" onClick={actions.fit} />
                <Tool glyph={props.suggesting ? 'busy' : 'xc-distance'} spin={props.suggesting} label={props.suggesting ? 'Finding…' : 'Suggest'} title="Suggest XC route" disabled={!online.value || props.suggesting} onClick={() => actions.suggestNow?.()} />
                <Tool glyph="loop" label="Loop" title="Close the loop" disabled={props.points.length < 2 || closed(props.points)} onClick={actions.closeLoop} />
                <Tool glyph="reverse" label="Reverse" disabled={props.points.length < 2} onClick={actions.reverse} />
                <Tool glyph="copy" label="Copy" title="Copy coordinates" onClick={() => copyCoordinates(props.points, actions)} />
                <Tool glyph={drawGlyph} label={props.drawing ? 'Stop' : 'Draw'} title={drawLabel} pressed={props.drawing} narrow onClick={actions.draw} />
                <Tool glyph="trash" label="Clear" danger onClick={actions.clear} />
              </div>
              {menuOpen ? <Recent actions={actions} units={units} /> : null}
            </div>
          </details>
        </span>
      </footer>
    </section>
  );
}

/** The sheet's heights, least first. */
const HEIGHTS: readonly Sheet[] = ['peek', 'half', 'full'];
function stepSheet(sheet: Sheet, by: number, onSheet: RouteActions['sheet']) {
  const next = HEIGHTS[Math.max(0, Math.min(2, HEIGHTS.indexOf(sheet) + by))]!;
  if (next !== sheet) onSheet(next);
}

/**
 * The sheet's grip, as on the Place sheet: a tap folds the profile away or brings back the height last open,
 * drags run through the shared elastic `sheetDrag` controller on RouteStrip, and up/down arrow keys step it.
 */
function Grip({ sheet, opened, onSheet }: { sheet: Sheet; opened: Sheet; onSheet(next: Sheet): void }) {
  const step = (by: number) => stepSheet(sheet, by, onSheet);
  const tap = () => onSheet(sheet === 'peek' ? opened : 'peek');
  return (
    <button type="button" class="route-grip" aria-label={`Profile height: ${SHEET_WORD[sheet]}`} aria-expanded={sheet !== 'peek'} aria-controls="route-profile"
      onKeyDown={event => { if (event.key === 'ArrowUp') { event.preventDefault(); step(1); } else if (event.key === 'ArrowDown') { event.preventDefault(); step(-1); } }}
      onClick={tap}>
      <i aria-hidden="true" />
    </button>
  );
}

/** The start hour: the day, then the day's hours coloured by the worst the route meets from each. */
function HourRow({ hours, selected, conditions, stale, onStart }: { hours: Hours; selected: string | null; conditions: StripProps['hourConditions']; stale: boolean; onStart(id: string): void }) {
  const row = useRef<HTMLDivElement>(null);
  const day = hours.days.find(item => item.key === hours.day);
  // The chosen hour sits centred, set before paint and only when the choice or day changes, so the row never slides
  // under a finger as colours arrive.
  const shown = hours.hours.length > 0;
  useLayoutEffect(() => {
    const strip = row.current, chip = strip?.querySelector<HTMLElement>('[aria-pressed="true"]');
    if (!strip || !chip) return;
    const at = chip.getBoundingClientRect().left - strip.getBoundingClientRect().left + strip.scrollLeft;
    strip.scrollLeft = at - (strip.clientWidth - chip.offsetWidth) / 2;
  }, [selected, hours.day, shown]);
  if (!hours.hours.length) return null;
  return (
    <div class="route-hours" role="group" aria-label="Start time" data-stale={stale ? '' : undefined}>
      <details class="pop route-day">
        <summary class="route-day-button" title="Day">{day ? WEEKDAYS[day.weekday] : '…'}</summary>
        <div class="route-day-pop pop-body">
          {hours.days.map(item => (
            <button key={item.key} type="button" aria-pressed={item === day} data-dismiss onClick={() => onStart(item.frame)}>{WEEKDAYS[item.weekday]}</button>
          ))}
        </div>
      </details>
      <div class="route-hour-chips" ref={row}>
        {hours.hours.map((item, i) => {
          const met = stale ? undefined : conditions?.[i]?.condition, hazard = !stale && conditions?.[i]?.hazard;
          // Whole hours read `14`; a zone off the hour (India, central Australia) reads `14:30`.
          const hour = String(item.hour).padStart(2, '0'), time = `${hour}:${String(item.minute).padStart(2, '0')}`;
          return (
            <button key={item.frame} type="button" class="route-hour-chip" aria-pressed={item.frame === selected}
              aria-busy={met === undefined ? 'true' : undefined} data-condition={met} data-hazard={hazard && met !== 'hazard' ? '' : undefined} style={met && met !== 'none' ? { '--swatch-bg': CONDITION_COLOUR[met] } : undefined}
              aria-label={`Start ${time}, ${met ? CONDITION_WORD[met] : 'loading'}${hazard && met !== 'hazard' ? ', hazard on part' : ''}`}
              onClick={() => onStart(item.frame)}>{item.minute ? time : hour}</button>
          );
        })}
      </div>
    </div>
  );
}
const CONDITION_WORD: Readonly<Record<Condition, string>> = { none: 'no forecast', hazard: 'hazard', nolift: 'no lift', low: 'low ceiling', unstable: 'unstable air', advisory: 'weather advisory', weak: 'weak lift', good: 'workable lift' };

type TaskProps = Pick<StripProps, 'points' | 'taskHeights' | 'actions' | 'taskBlocked'>;

/** The route's Offline switch, file formats, link and XCTrack handoff. */
function Download({ start, distance, offlineSupported, offline, packable, offlinePack, ...task }: TaskProps & {
  start: string; distance: string; offlineSupported: boolean; offline: boolean; packable: boolean; offlinePack: PackState | null;
}) {
  const { actions, taskBlocked } = task;
  const [open, setOpen] = useState(false);
  const [qr, setQr] = useState<string | null>(null);
  // A task waits for the turnpoint heights after the pop closes: the button runs the progress bar meanwhile.
  const [waiting, setWaiting] = useState(false);
  const saving = useRef(0);
  useLayoutEffect(() => () => { saving.current = -1; }, []);
  const save = async (format: TaskFormat) => {
    const id = ++saving.current, needsHeight = NEED_HEIGHT.has(format);
    setWaiting(needsHeight);
    try {
      const [points, { download, taskFile }] = await Promise.all([actions.waypoints(needsHeight), import('./route-export')]);
      if (id !== saving.current || points === undefined) return;
      if (points) download(taskFile(format, points)); else actions.hint(NO_HEIGHTS);
    } catch {
      if (id === saving.current) actions.hint(EXPORT_FAILED);
    } finally {
      if (id === saving.current) setWaiting(false);
    }
  };
  const currentLink = () => {
    if (actions.shareUrl) return actions.shareUrl();
    const fallback = new URL(location.href);
    fallback.searchParams.set('routeFit', '1');
    return fallback.href;
  };
  const link = open ? currentLink() : '';
  useLayoutEffect(() => {
    setQr(null);
    if (!link) return;
    let live = true;
    void import('./route-export').then(({ qrSvg }) => {
      if (live) setQr(qrSvg(link));
    }).catch(() => { if (live) actions.hint(EXPORT_FAILED); });
    return () => { live = false; };
  }, [link, actions]);
  const kept = offline && packable;
  const status = kept ? offlinePack?.status ?? null : null;
  const dot = offlineSupported && (status === 'whole' || status === 'stopped') ? status : null;
  return (
    <details class="pop route-menu" onToggle={event => setOpen((event.currentTarget as HTMLDetailsElement).open)}>
      <summary class="route-tool" aria-label="Download or share" title="Download" aria-busy={waiting}>
        <Glyph id="download" width={18} height={18} />
        {dot ? <span class="route-offline-dot" data-status={dot} aria-hidden="true" /> : null}
        {waiting ? <span class="route-progress" data-run /> : null}
      </summary>
      <div class="route-pop pop-body">
        {offlineSupported ? (
          <>
            <div class="route-offline" data-idle={packable ? undefined : ''}>
              <button type="button" id="route-offline" class="route-offline-toggle" role="switch" aria-checked={kept}
                onClick={() => { if (packable) actions.setOffline?.(!offline); }}>
                <Glyph id="offline" width={16} height={16} />
                <span class="route-offline-label">Offline</span>
                {!packable ? <span class="route-offline-state">Too wide</span>
                  : status === 'active' ? <span class="route-offline-state">{`${offlinePack!.percent ?? 0}%`}</span>
                  : status === 'waiting' ? <span class="route-offline-state" role="img" aria-label="Waiting"><Glyph id="busy" width={14} height={14} /></span>
                  : status === 'whole' ? <span class="route-offline-state" data-status="whole" role="img" aria-label="Downloaded"><Glyph id="check" width={14} height={14} /></span>
                  : null}
                <span class="switch" aria-hidden="true" />
              </button>
              {status === 'stopped' ? (
                <button type="button" class="route-offline-retry" data-tone="warn" aria-label="Retry offline download" title="Retry offline" onClick={() => actions.retryOffline?.()}>
                  <Glyph id="retry" width={16} height={16} />
                </button>
              ) : null}
            </div>
            <hr />
          </>
        ) : null}
        <div class="route-row" role="group" aria-label="Download">
          {TASK_FORMATS.map(format => (
            <button key={format} type="button" title={taskBlocked && NEED_HEIGHT.has(format) ? NO_HEIGHTS : `Download .${format}`} disabled={taskBlocked && NEED_HEIGHT.has(format)}
              data-tone={taskBlocked && NEED_HEIGHT.has(format) ? 'warn' : undefined} data-dismiss onClick={() => void save(format)}>{`.${format}`}</button>
          ))}
        </div>
        <hr />
        {qr ? <img class="route-qr" alt="Route link QR code" width="176" height="176" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} /> : null}
        <button type="button" data-dismiss onClick={() => {
          const summary = { startName: task.points[0]?.name || undefined, distance: distance || undefined };
          if (actions.share) { actions.share(summary); return; }
          shareLink({ url: currentLink(), text: [summary.startName || 'Route', summary.distance, start].filter(Boolean).join(' · '), hint: actions.hint });
        }}><Glyph id="share" width={16} height={16} />Share{start && <span class="route-times">Start {start}</span>}</button>
        <hr />
        {open ? <XcTrack {...task} /> : null}
      </div>
    </details>
  );
}

async function prepareTask(actions: RouteActions) {
  const [waypoints, { xctrackCode, xctrackLink, qrSvg, taskFile, download }] =
    await Promise.all([actions.waypoints(true), import('./route-export')]);
  return waypoints && {
    qr() {
      const text = xctrackCode(waypoints);
      return text && (qrSvg(text) ?? '');
    },
    link: () => xctrackLink(waypoints),
    file: () => taskFile('xctsk', waypoints),
    download
  };
}

/** Show the QR first on desktop and iPhone. Android can open the task directly. */
function XcTrack({ actions, taskBlocked: blocked, points, taskHeights }: TaskProps) {
  const [open, setOpen] = useState(false);
  const [ready, setReady] = useState<Awaited<ReturnType<typeof prepareTask>>>(null);
  const waiting = open && !ready;
  const qrFirst = typeof matchMedia === 'function' && matchMedia(FINE_MEDIA).matches || /iPhone|iPad|iPod/.test(navigator.userAgent);
  const [showQr, setShowQr] = useState(false);
  const qr = useMemo(() => ready && (qrFirst || showQr) ? ready.qr() : null, [ready, qrFirst, showQr]);
  // Link, QR and file must describe the same edit, even when terrain settles after Send opens.
  useLayoutEffect(() => {
    setReady(null);
    if (!open || blocked) { setOpen(false); setShowQr(false); return; }
    let live = true;
    void prepareTask(actions).then(task => {
      if (!live) return;
      if (!task) { setOpen(false); if (task === null) actions.hint(NO_HEIGHTS); return; }
      setReady(task);
    }, () => {
      if (live) { setOpen(false); actions.hint(EXPORT_FAILED); }
    });
    return () => { live = false; };
  }, [open, blocked, actions, points, taskHeights]);
  // In a short menu, scroll the whole code into view when it arrives.
  const handoff = useRef<HTMLDivElement>(null);
  const image = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const target = image.current ?? handoff.current;
    if (!target) return;
    const reveal = () => target.scrollIntoView({ block: 'nearest' });
    reveal();
    window.addEventListener('resize', reveal);
    return () => window.removeEventListener('resize', reveal);
  }, [qr, ready]);
  const share = async () => {
    if (!ready) return;
    const { download } = ready;
    const file = ready.file(), shared = new File([file.text], file.name, { type: file.type });
    if (navigator.canShare?.({ files: [shared] })) await navigator.share({ files: [shared] }).catch((error: unknown) => {
      if ((error as Error | null)?.name === 'NotAllowedError') download(file);
    });
    else download(file);
  };
  return (
    <>
      <button type="button" class="route-send" aria-expanded={open} aria-busy={waiting} disabled={blocked} data-tone={blocked ? 'warn' : undefined} title={blocked ? NO_HEIGHTS : undefined}
        onClick={() => setOpen(!open)}>
        <Glyph id="qr" width={18} height={18} /> Send to XCTrack
        {waiting ? <span class="route-progress" data-run /> : null}
      </button>
      {open && ready ? (
        <div ref={handoff} class="route-xctrack">
          {qr ? <img ref={image} class="route-qr" alt="XCTrack task QR code" width="200" height="200" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} />
            : qr === '' ? <p class="route-pop-note">Too many turnpoints</p> : null}
          {!qrFirst ? (
            <>
              <a class="route-pop-action" href={ready.link()} target="_blank" rel="noopener noreferrer">Open in XCTrack</a>
              <button type="button" class="route-pop-action" onClick={() => void share()}>Share .xctsk</button>
              {qr === null ? <button type="button" class="route-pop-action" onClick={() => setShowQr(true)}>QR code</button> : null}
            </>
          ) : null}
        </div>
      ) : null}
    </>
  );
}

/** Cruise speed presets, km/h or mph as shown: the usual average speeds of a cross-country flight. */
const SPEED_PRESETS: Readonly<Record<WindSpeedUnit, readonly number[]>> = { 'km/h': [15, 20, 25, 30, 40, 55], mph: [10, 12, 15, 20, 25, 34] };

/** Cruise speed: Air|Ground mode toggle, − / + a shown unit, 5–80 km/h presets, and optional XC wing polar. */
function Speed({ kmh, mode, units, children, onSpeed, onMode }: {
  kmh: number; mode: SpeedMode; units: DisplayUnits; children: ComponentChildren;
  onSpeed(kmh: number): void; onMode(mode: SpeedMode): void;
}) {
  const wind = resolvedWindUnit(units), unit = wind === 'mph' ? KM_PER_MILE : 1, shown = Math.round(kmh / unit);
  return (
    <div class="route-speed" role="group" aria-label={mode === 'ground' ? 'Ground average speed' : 'Still-air average speed'}>
      <div class="route-speed-head">
        <span class="route-speed-mode" role="group" aria-label="Speed mode">
          {(['air', 'ground'] as const).map(m => (
            <button key={m} type="button" aria-pressed={mode === m} onClick={() => onMode(m)}>{m === 'air' ? 'Air' : 'Ground'}</button>
          ))}
        </span>
        <button type="button" aria-label="Slower" onClick={() => onSpeed((shown - 1) * unit)}>−</button>
        <output>{speedText(kmh, units)}</output>
        <button type="button" aria-label="Faster" onClick={() => onSpeed((shown + 1) * unit)}>+</button>
      </div>
      <div class="route-chips">
        {SPEED_PRESETS[wind].map(value => <button key={value} type="button" aria-pressed={shown === value} onClick={() => onSpeed(value * unit)}>{value}</button>)}
      </div>
      {children}
    </div>
  );
}

const SCENARIO_IDS: readonly SensitivityId[] = ['delay30', 'delay60', 'slower'];
const scenarioTag = (id: SensitivityId, units: DisplayUnits): string =>
  id === 'delay30' ? '+30m' : id === 'delay60' ? '+60m' : resolvedWindUnit(units) === 'mph' ? '−3 mph' : '−5 km/h';

/** Only the ±15m steps change the start. Each scenario previews its own crux. */
function SensitivityRow({ profile, open, scenarios, stale, units, timeZone, coarse, canStepEarlier, canStepLater, onStep, onPreview }: {
  profile: RouteProfile;
  open: boolean;
  scenarios: readonly SensitivityScenario[] | null;
  stale: boolean;
  units: DisplayUnits;
  timeZone: string;
  coarse: boolean;
  canStepEarlier: boolean;
  canStepLater: boolean;
  onStep(deltaMin: number): void;
  onPreview: RouteActions['scrub'];
}) {
  const [activeId, setActiveId] = useState<SensitivityId | null>(null);
  const hadPreview = useRef(false), previewCb = useRef(onPreview);
  previewCb.current = onPreview;
  const clearPreview = () => { if (hadPreview.current) { hadPreview.current = false; previewCb.current(null); } };
  // Reset preview & map cursor on route/start/speed change, re-read, or sheet collapse, while preserving it across async wind/parent updates.
  useEffect(() => { setActiveId(null); clearPreview(); }, [profile.samples, open]);
  useEffect(() => { if (stale) { setActiveId(null); clearPreview(); } }, [stale]);
  useEffect(() => clearPreview, []);
  const list: readonly SensitivityScenario[] = scenarios ?? SCENARIO_IDS.map(id => ({ id, available: false }));
  const active = open && !stale && activeId ? list.find((item): item is Extract<SensitivityScenario, { available: true }> => item.id === activeId && item.available) ?? null : null;
  const toggle = (item: Extract<SensitivityScenario, { available: true }>) => {
    const next = activeId === item.id ? null : item.id;
    setActiveId(next);
    hadPreview.current = next !== null;
    if (next) onPreview(item.focusAtM, item.focusFrame);
    else onPreview(null);
  };
  const activeBadge = active ? verdictBadge(active.verdict, units) : null;
  const length = profile.cumulative.at(-1) ?? 0;
  const activeUnknown = !!active && (active.blocked || active.unforecastM > length / 2);
  const activeRough = !!active && !activeUnknown && roughArrival(active.unforecastM, length);
  return (
    <div class="route-sensitivity" role="group" aria-label="Start sensitivity" aria-busy={stale ? 'true' : undefined}>
      <div class="route-sens-row">
        <div class="route-step-group" role="group" aria-label="Change start">
          {([-15, 15] as const).map(d => (
            <button key={d} type="button" class="route-step-btn" aria-label={`15 minutes ${d < 0 ? 'earlier' : 'later'}`}
              disabled={stale || !(d < 0 ? canStepEarlier : canStepLater)} onClick={() => onStep(d)}>{d < 0 ? '−15m' : '+15m'}</button>
          ))}
        </div>
        {!active && <span class="route-pop-label" aria-hidden="true">Preview</span>}
        <div class="route-sens-pills">
          {list.map(item => {
            const tag = scenarioTag(item.id, units);
            if (!item.available) {
              return <button key={item.id} type="button" class="route-sens-pill" data-scenario={item.id} data-unavailable="" disabled aria-label={`Preview ${tag}: unavailable`}><span>{tag}</span><span>—</span></button>;
            }
            const badge = verdictBadge(item.verdict, units);
            return (
              <button key={item.id} type="button" class="route-sens-pill" data-scenario={item.id} data-tone={badge.tone}
                disabled={stale} aria-pressed={!stale && activeId === item.id} aria-label={`Preview ${tag}: ${badge.label}`} title={`${tag} · ${badge.label}`}
                style={badge.tone === 'good' ? { '--swatch-bg': CONDITION_COLOUR.good } : undefined} onClick={() => toggle(item)}>
                <span>{tag}</span>
                <span class="route-sens-val"><Glyph id={badge.glyph} width={12} height={12} />{badge.figure}</span>
              </button>
            );
          })}
        </div>
      </div>
      {active && activeBadge ? (
        <div class="route-sens-preview" data-tone={activeBadge.tone} role="status">
          <span>Preview {scenarioTag(active.id, units)}</span>
          {active.limitingLeg !== null ? <span>{`Leg ${active.limitingLeg + 1}`}</span> : null}
          {active.focusAtM !== null ? <span>{distanceText(active.focusAtM, units)}</span> : null}
          <span class="route-sens-val"><Glyph id={activeBadge.glyph} width={12} height={12} />{activeBadge.figure ?? activeBadge.label}</span>
          <span class="route-sens-preview-eta">{cardHour(active.startMs, timeZone)} → {activeUnknown ? '—' : formatArrival(active.startMs, active.arrivalMs - active.startMs, active.speedMode, timeZone, activeRough, coarse || (active.stepHours ?? 1) > 1)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** One route tool: its glyph over a one-word label. */
function Tool({ glyph, label, title, disabled, narrow, danger, spin, pressed, onClick }: { glyph: GlyphId; label: string; title?: string; disabled?: boolean; narrow?: boolean; danger?: boolean; spin?: boolean; pressed?: boolean; onClick(): void }) {
  return (
    <button type="button" class={narrow ? 'route-narrow' : undefined} data-danger={danger ? '' : undefined} aria-pressed={pressed ? 'true' : undefined} aria-busy={spin ? 'true' : undefined} title={title ?? label} disabled={disabled} data-dismiss onClick={onClick}>
      <Glyph id={glyph} width={22} height={22} class={spin ? 'xc-spin' : undefined} /><span>{label}</span>
    </button>
  );
}

/** The last turnpoint back on the first: the route is a loop already. */
const closed = (points: readonly Turnpoint[]) => points.length > 2 && points[0]!.lat === points.at(-1)!.lat && points[0]!.lon === points.at(-1)!.lon;

/** When a recent route closed: today's clock time, else the weekday. */
function savedWhen(ms: number | null): string {
  if (ms === null) return '';
  const at = new Date(ms), now = new Date();
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : now.getTime() - ms < 6 * DAY_MS ? WEEKDAYS[at.getDay()]! : at.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** Routes closed lately: the launch it starts on, its length and turnpoints, and when; a tap brings it back. */
function Recent({ actions, units }: { actions: RouteActions; units: DisplayUnits }) {
  const routes = actions.recent();
  if (!routes.length) return null;
  return (
    <div class="route-recent" role="group" aria-label="Recent routes">
      <span class="route-pop-label">Recent</span>
      {routes.map((route, i) => {
        const length = cumulativeM(route.points).at(-1) ?? 0, turnpoints = Math.max(0, route.points.length - 2), start = route.points[0]!;
        const name = route.name ?? `${Math.abs(start.lat).toFixed(2)}°${start.lat < 0 ? 'S' : 'N'} ${Math.abs(start.lon).toFixed(2)}°${start.lon < 0 ? 'W' : 'E'}`;
        return (
          <button key={i} type="button" data-dismiss onClick={() => actions.openRecent(route)}>
            <span class="route-recent-start" aria-hidden="true"><Glyph id={closed(route.points) ? 'loop' : 'play'} width={12} height={12} /></span>
            <span class="route-recent-name">{name}</span>
            <span class="route-recent-meta">{distanceText(length, units)}{turnpoints ? ` · ${turnpoints} TP` : ''}</span>
            <span class="route-recent-when">{savedWhen(route.savedMs)}{route.routeControlled && <><br />{CHECK_CLEARANCE}</>}</span>
          </button>
        );
      })}
    </div>
  );
}
