import { formatAltitude, shortTimeZoneNameAt, timeZoneOffsetMinutesAt, type PinnedBuild, type UnitSystem } from '@av/client';
import { displayedWindSpeed, shownClearanceM, windSpeedUnitLabel } from '@av/contracts/units';
import type { WindgramTheme } from '@av/windgram';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { PackState } from '../../app/pack-wiring';
import { cardHour } from '../point/point-card';
import { HAZARD_GLYPH, HAZARD_WORD } from '../point/hazard-items';
import { FINE_MEDIA } from '../../platform/layout';
import { Glyph } from '../../ui/glyphs';
import { cumulativeM, distanceText, flightMs, type SpeedMode, type Turnpoint } from './route-model';
import { clockText, coarseClockText, roundShown, RouteProfileChart, type RouteProfile } from './route-profile';
import { CONDITION_COLOUR, groundArrivalRangeMs, hazardRuns, roughArrival, unforecastM, type Condition, type Verdict } from './route-reading';
import type { SensitivityId, SensitivityScenario } from './route-sensitivity';
import type { RouteFormat, Waypoint } from './route-export';
import type { RecentRoute } from './route-types';
import type { WaveTransectProps } from './wave-transect';

/** Route cross-section mode: XC thermal/flight profile or fixed-hour Wave transect. */
export type RouteMode = 'xc' | 'wave';

/** How much of the strip shows: the head, the head and the profile, or a taller profile. */
export type Sheet = 'peek' | 'half' | 'full';
/** The size button steps large, small, min and round again. */
const NEXT_SHEET: Readonly<Record<Sheet, Sheet>> = { full: 'half', half: 'peek', peek: 'full' };
const SHEET_WORD: Readonly<Record<Sheet, string>> = { full: 'large', half: 'small', peek: 'hidden' };

export interface RouteActions {
  undo(): void;
  /** Reads the route again after a read lost tiles. */
  retry(): void;
  draw(): void;
  add(): void;
  recent(): readonly RecentRoute[];
  openRecent(route: readonly Turnpoint[]): void;
  closeLoop(): void;
  reverse(): void;
  clear(): void;
  fit(): void;
  /** Sets the cruise speed, km/h. */
  speed(kmh: number): void;
  /** Switches between still-air (`'air'`) and achieved ground-average (`'ground'`) speed modes. */
  speedMode?(mode: SpeedMode): void;
  scrub(atM: number | null): void;
  sheet(next: Sheet): void;
  /** Switches between XC and Wave cross-section modes. */
  mode?(next: RouteMode): void;
  /** Starts the route at frame `id`. */
  startAt(id: string): void;
  /** Steps departure time by `deltaMin` minutes (e.g. `±15`). */
  stepStart?(deltaMin: number): void;
  /** Shifts an out-of-horizon departure to `ms` on `frame` after explicit pilot confirmation. */
  shiftDeparture(ms: number, frame: string): void;
  close(): void;
  hint(text: string): void;
  /** Keeps or drops the route's offline pack. */
  setOffline?(on: boolean): void;
  /** Retries offline downloads that stopped short. */
  retryOffline?(): void;
  /** The turnpoints with names and ground heights, for export; for a `task`, null without every height. */
  waypoints(task: boolean): Promise<Waypoint[] | null>;
}

interface StripProps {
  readonly points: readonly Turnpoint[];
  readonly profile: RouteProfile | null;
  readonly verdict: Verdict | null;
  /** The profile answers the route, start, speed and build on screen; its verdict and times show only then. */
  readonly current: boolean;
  /** The turnpoint heights a task needs could not be read: .xctsk, CUP and XCTrack are off. */
  readonly taskBlocked: boolean;
  readonly loading: boolean;
  readonly speedKmh: number;
  readonly speedMode?: SpeedMode;
  readonly units: UnitSystem;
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
  /** Coarsest scheduled frame cadence (hours) spanned by the route's samples; shown when > 1. */
  readonly stepHours?: number;
  /** Set when the asked departure lies outside the selected model's forecast horizon. */
  readonly outOfHorizon?: { readonly askedMs: number; readonly suggested: { readonly frame: string; readonly ms: number } } | null;
  readonly mode?: RouteMode;
  readonly waveAvailable?: boolean;
  readonly wave?: { readonly build: PinnedBuild | null; readonly frameId: string | null; readonly baseUrl: string };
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
  const clock = new Date(ms + timeZoneOffsetMinutesAt(ms, timeZone) * 60_000);
  return `${MONTHS[clock.getUTCMonth()]} ${clock.getUTCDate()}`;
}

/** A task carries every turnpoint's height. */
const TASK_FORMATS: ReadonlySet<RouteFormat> = new Set(['xctsk', 'cup']);
const NO_HEIGHTS = 'No ground heights';

/** Downloads the route as `format`, loading the export chunk on first use. */
async function saveAs(format: RouteFormat, actions: RouteActions): Promise<void> {
  const points = actions.waypoints(TASK_FORMATS.has(format)), { download, routeFile } = await import('./route-export');
  const ready = await points;
  if (ready) download(routeFile(format, ready)); else actions.hint(NO_HEIGHTS);
}
const MPH = 1.609344;
const speedText = (kmh: number, units: UnitSystem) => units === 'imperial' ? `${Math.round(kmh / MPH)} mph` : `${kmh} km/h`;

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

type GlyphId = Parameters<typeof Glyph>[0]['id'];
/** The head's badge for a verdict: a glyph, a figure where one helps, a tone, and the words for a screen reader. */
function verdictBadge(verdict: Verdict, units: UnitSystem): { glyph: GlyphId; figure: string | null; tone: string; label: string } {
  const altitude = (m: number) => formatAltitude(roundShown(m, units), units);
  switch (verdict.kind) {
    case 'hazard': {
      const factor = verdict.factor === 'unknown' ? null : verdict.factor;
      return { glyph: (factor && HAZARD_GLYPH[factor]) ?? 'warn', figure: null, tone: 'hazard', label: (factor && HAZARD_WORD[factor]) ?? 'Hazard' };
    }
    case 'parent-hazard': {
      const factor = verdict.factor === 'unknown' ? null : verdict.factor;
      const word = (factor && HAZARD_WORD[factor]) ?? 'Hazard';
      return { glyph: (factor && HAZARD_GLYPH[factor]) ?? 'warn', figure: verdict.model, tone: 'hazard', label: `${verdict.model} ${word}` };
    }
    case 'headwind': case 'crosswind': {
      const head = verdict.kind === 'headwind', speed = `${displayedWindSpeed(Math.abs(verdict.mps), units) ?? 0}`;
      return { glyph: 'wind-mini', figure: head ? `−${speed}` : speed, tone: 'warn', label: `${head ? 'Head' : 'Cross'}wind ${speed} ${windSpeedUnitLabel(units)} on leg ${verdict.leg + 1}` };
    }
    case 'nolift': return { glyph: 'climb', figure: '0', tone: 'muted', label: 'No lift' };
    case 'low': {
      if (verdict.clearanceM === null) return { glyph: 'ground', figure: null, tone: 'warn', label: 'Low ceiling' };
      const shown = shownClearanceM(verdict.clearanceM, units), figure = formatAltitude(shown, units).replace('-', '−');
      return shown < 0 ? { glyph: 'ground', figure, tone: 'below', label: `Ceiling ${formatAltitude(-shown, units)} below ground` }
        : { glyph: 'ground', figure, tone: 'warn', label: `Ceiling ${figure} above ground` };
    }
    case 'unstable': return { glyph: 'parcel', figure: null, tone: 'warn', label: verdict.advisory === 'storm-risk' ? 'Storm risk' : 'Unstable air' };
    case 'advisory': return verdict.factor === 'low-cloud'
      ? { glyph: 'clouds', figure: null, tone: 'warn', label: 'Low cloud' }
      : { glyph: HAZARD_GLYPH[verdict.factor], figure: null, tone: 'warn', label: HAZARD_WORD[verdict.factor] };
    case 'weak': return { glyph: 'climb', figure: null, tone: 'weak', label: 'Weak lift' };
    case 'none': return { glyph: 'info', figure: null, tone: 'muted', label: 'No forecast' };
    case 'partial': return { glyph: 'info', figure: distanceText(verdict.coveredM, units), tone: 'muted', label: `Covered ${distanceText(verdict.coveredM, units)}` };
    case 'unchecked': {
      const figure = verdict.m !== null ? altitude(verdict.m) : null;
      return { glyph: 'info', figure, tone: 'muted', label: figure ? `Incomplete · ${figure}` : 'Incomplete' };
    }
    case 'ceiling': return { glyph: verdict.cloudBase ? 'clouds' : 'lift', figure: altitude(verdict.m), tone: 'good', label: `${verdict.cloudBase ? 'Cloud base' : 'Top of lift'} ${altitude(verdict.m)}` };
  }
}

/** Copies the turnpoints as "lat, lon" lines for pasting elsewhere. */
function copyCoordinates(points: readonly Turnpoint[], actions: RouteActions): void {
  const text = points.map(point => `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}${point.name ? ` ${point.name}` : ''}`).join('\n');
  void navigator.clipboard?.writeText(text).then(() => actions.hint('Coordinates copied'), () => actions.hint('Couldn\'t copy'));
}

/**
 * The planner's sheet: the head (distance, times, verdict, Undo, ⋯, close) pinned at the bottom, and above it
 * the profile at the height the pilot picked. Resizing grows the sheet upward, so no head control moves.
 */
export function RouteStrip(props: StripProps) {
  const { profile, units, actions, sheet } = props;
  const fresh = props.current && profile && profile.points === props.points ? profile : null;
  // Geometry follows edits immediately; times and verdict wait for the current request.
  const length = props.points.length > 1 ? cumulativeM(props.points).at(-1) ?? null : null;
  // The arrival waits for the ground-speed read: until then it would be a still-air guess.
  // Without the forecast there is no arrival; one timed over a long stretch without forecast is rough (≈), and one
  // mostly without it is no arrival at all.
  const unforecast = fresh && !fresh.pending && props.failed !== 'forecast' ? fresh.unforecastM ?? unforecastM(fresh.samples, fresh.values, length ?? 0) : 0;
  const unknownEnd = props.failed === 'forecast' || unforecast > (length ?? 0) / 2;
  const stalled = !!fresh && !fresh.pending && (fresh.stallAtM != null || fresh.legSpeedMps.includes(null));
  const rough = !unknownEnd && !stalled && roughArrival(unforecast, length ?? 0);
  const coarse = (props.stepHours ?? 1) > 1;
  const speedMode: SpeedMode = fresh?.speedMode ?? props.speedMode ?? 'air';
  const durationMs = fresh ? flightMs(fresh.cumulative, length ?? 0, fresh.speedMps, fresh.legSpeedMps, fresh.speedSpans) : NaN;
  const [start, end] = fresh ? [cardHour(fresh.startMs, props.timeZone), fresh.pending ? '…' : unknownEnd || stalled ? '—'
    : formatArrival(fresh.startMs, durationMs, speedMode, props.timeZone, rough, coarse)] : ['', ''];
  const tzAbbr = fresh ? shortTimeZoneNameAt(fresh.startMs, props.timeZone) : '';
  const tzTitle = props.timeZoneFallback ? 'Timezone unavailable — showing UTC' : `Route start time zone (${props.timeZone})`;
  const timesTitle = unforecast && (rough || unknownEnd) ? `Start → arrival (${rough ? '≈: ' : ''}no forecast for ${distanceText(unforecast, units)} of it)` : 'Start → arrival';
  const retryLabel = props.failed === 'forecast' ? 'Forecast didn\'t load: retry' : 'Terrain didn\'t load: retry';
  const knownHazard = props.verdict?.kind === 'hazard' || props.verdict?.kind === 'parent-hazard';
  // A read that failed withholds non-hazard verdicts behind ↻, while keeping known hazards visible.
  const badge = fresh && props.verdict && (props.failed !== 'forecast' || knownHazard) ? verdictBadge(props.verdict, units) : null;
  const ooh = props.outOfHorizon ?? null;
  const askedDate = ooh ? shortDate(ooh.askedMs, props.timeZone) : '';
  const askedClock = ooh ? cardHour(ooh.askedMs, props.timeZone) : '';
  const askedTz = ooh ? shortTimeZoneNameAt(ooh.askedMs, props.timeZone) : '';
  const askedLabel = ooh ? `${askedDate} ${askedClock}${askedTz ? ` ${askedTz}` : ''}` : '';
  const suggestedDate = ooh ? shortDate(ooh.suggested.ms, props.timeZone) : '';
  const suggestedClock = ooh ? cardHour(ooh.suggested.ms, props.timeZone) : '';
  const suggestedTz = ooh ? shortTimeZoneNameAt(ooh.suggested.ms, props.timeZone) : '';
  const suggestedLabel = ooh ? `${suggestedDate} ${suggestedClock}${suggestedTz ? ` ${suggestedTz}` : ''}` : '';
  // The last open height, so the head's tap brings back what the pilot chose.
  const opened = useRef<Sheet>(sheet === 'peek' ? 'half' : sheet);
  // Hold the last sensitivity scenarios across pending re-reads so the row stays mounted and the sheet does not jump.
  const liveSensitivity = fresh && !fresh.pending && (props.sensitivity || props.canStepEarlier || props.canStepLater)
    ? { profile: fresh, scenarios: props.sensitivity ?? null }
    : null;
  const lastSensitivity = useRef<{ profile: RouteProfile; scenarios: readonly SensitivityScenario[] | null } | null>(null);
  if (liveSensitivity) lastSensitivity.current = liveSensitivity;
  else if (!profile || (fresh && !fresh.pending) || lastSensitivity.current?.profile.points !== props.points || (!props.loading && !props.current)) lastSensitivity.current = null;
  const shownSensitivity = liveSensitivity ?? lastSensitivity.current;
  const sensitivityStale = !liveSensitivity;
  // Recent routes are read and named only while ⋯ is open.
  const [menuOpen, setMenuOpen] = useState(false);
  const mode: RouteMode = props.mode === 'wave' && props.waveAvailable ? 'wave' : 'xc';
  const [WaveComp, setWaveComp] = useState<((p: WaveTransectProps) => ReturnType<typeof RouteProfileChart>) | null>(null);
  const [waveLoadFailed, setWaveLoadFailed] = useState(false);
  const [waveRetry, setWaveRetry] = useState(0);
  useEffect(() => {
    if (mode !== 'wave' || WaveComp) return;
    let active = true;
    setWaveLoadFailed(false);
    void import('./wave-transect')
      .then(mod => { if (active) setWaveComp(() => mod.WaveTransect); })
      .catch(() => { if (active) setWaveLoadFailed(true); });
    return () => { active = false; };
  }, [mode, WaveComp, waveRetry]);
  if (sheet !== 'peek') opened.current = sheet;
  const clear = <button type="button" class="route-tool route-wide" aria-label="Clear the route" title="Clear" onClick={actions.clear}><Glyph id="trash" width={18} height={18} /></button>;
  return (
    <section id="route-strip" class="route-strip glass" aria-label="Route" data-sheet={sheet}>
      {/* Undo and close sit in the top corners: neither changes the sheet's height, so neither moves under the finger. */}
      <div class="route-top">
        <button type="button" class="route-close" aria-label="Undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z" disabled={!props.canUndo} onClick={actions.undo}><Glyph id="undo" width={16} height={16} /></button>
        {sheet === 'peek' ? <PeekHandle profile={props.adding ? null : profile} dim={!fresh} onOpen={() => actions.sheet(opened.current)} /> : null}
        <button type="button" class="route-close" aria-label="Close the route" title="Close" onClick={actions.close}><Glyph id="close" width={12} height={12} /></button>
      </div>
      <div id="route-profile" class="route-body" hidden={sheet === 'peek'}>
        {mode === 'wave' && props.wave ? (
          WaveComp ? <WaveComp build={props.wave.build} points={props.points} frameId={props.wave.frameId} baseUrl={props.wave.baseUrl} units={units} theme={props.theme} onScrub={actions.scrub} />
            : waveLoadFailed ? (
              <div class="route-profile wave-empty" data-empty role="status">
                <button type="button" class="route-ooh-action" aria-label="Retry wave view" onClick={() => setWaveRetry(r => r + 1)}>↻</button>
              </div>
            )
            : <div class="route-profile" data-empty aria-busy="true"><span class="route-progress" data-run /></div>
        ) : profile ? <RouteProfileChart profile={profile} units={units} theme={props.theme} airspace={props.airspace} timeZone={props.timeZone} loading={props.loading && !fresh?.pending} noArrival={unknownEnd} coarse={coarse} onScrub={actions.scrub} />
          : ooh ? (
            <div class="route-profile route-out-of-horizon" data-empty role="status">
              <span class="route-ooh-label">{`${askedLabel} · Outside coverage`}</span>
              <button type="button" class="route-ooh-action" onClick={() => actions.shiftDeparture(ooh.suggested.ms, ooh.suggested.frame)}>
                {`Switch to ${suggestedLabel}`}
              </button>
            </div>
          )
          : <div class="route-profile" data-empty aria-busy="true"><span class="route-progress" data-run /></div>}
        {props.drawing ? <button type="button" class="route-note" aria-label="Stop drawing" title="Stop drawing" onClick={actions.draw}><Glyph id="draw" width={28} height={28} /><Glyph id="close" width={12} height={12} /></button> : null}
        {mode !== 'wave' && shownSensitivity ? (
          <SensitivityRow
            profile={shownSensitivity.profile} open={sheet !== 'peek'} scenarios={shownSensitivity.scenarios} stale={sensitivityStale}
            units={units} timeZone={props.timeZone} coarse={coarse}
            canStepEarlier={props.canStepEarlier ?? false} canStepLater={props.canStepLater ?? false}
            onStep={delta => actions.stepStart?.(delta)} onPreview={actions.scrub}
          />
        ) : null}
        <HourRow hours={props.hours} selected={props.selectedFrame} conditions={props.hourConditions} stale={props.hoursStale} onStart={actions.startAt} />
      </div>
      <header class="route-head">
        <button type="button" class="route-summary" aria-expanded={sheet !== 'peek'} aria-controls="route-profile"
          aria-label={`${sheet === 'peek' ? 'Show' : 'Hide'} the profile: ${length === null ? 'loading' : distanceText(length, units)}${start ? `, ${start} to ${fresh?.pending ? 'loading' : unknownEnd ? 'unknown' : `${rough ? 'about ' : ''}${end.replaceAll('≈', '')}`}${tzAbbr ? ` ${tzAbbr}` : ''}${props.timeZoneFallback ? ' (UTC fallback)' : ''}` : ''}${badge ? `, ${badge.label}` : ''}${ooh ? `, ${askedLabel} outside coverage` : ''}`}
          title={sheet === 'peek' ? 'Show the profile' : 'Hide the profile'} onClick={() => actions.sheet(sheet === 'peek' ? opened.current : 'peek')}>
          <span class="route-distance">{length === null ? '…' : distanceText(length, units)}</span>
          {start ? <span class="route-times" title={timesTitle}><span class="route-start">{`${start} → `}</span>{end}{tzAbbr ? <span class="route-tz" data-fallback={props.timeZoneFallback ? '' : undefined} title={tzTitle}>{tzAbbr}</span> : null}</span> : null}
          {fresh && (props.stepHours ?? 0) > 1 ? <span class="route-step" title={`${props.stepHours}-hourly frames`}>{`${props.stepHours}h step`}</span> : null}
          {/* The badge carries no words at rest: a mouse reads them in its title, and a tap shows them as a hint
              instead of toggling the sheet (the rest of the head still does, and keys reach the head's label). */}
          {badge ? <span class="route-verdict" data-tone={badge.tone} title={badge.label} style={badge.tone === 'good' ? { '--swatch-bg': CONDITION_COLOUR.good } : undefined}
            onClick={event => { event.stopPropagation(); actions.hint(badge.label); }}><Glyph id={badge.glyph} width={16} height={16} />{badge.figure}</span> : null}
          {!badge && ooh ? <span class="route-verdict" data-tone="warn" title={`${askedLabel} outside coverage`}><Glyph id="warn" width={16} height={16} />{askedDate}</span> : null}
        </button>
        {ooh ? <button type="button" class="route-shift" aria-label={`Switch to ${suggestedLabel}`} title={`Switch to ${suggestedLabel}`} onClick={() => actions.shiftDeparture(ooh.suggested.ms, ooh.suggested.frame)}>{`→ ${suggestedDate} ${suggestedClock}`}</button> : null}
        {fresh && props.failed ? <button type="button" class="route-tool route-retry" data-tone="warn" aria-label={retryLabel} title={retryLabel} onClick={actions.retry}><Glyph id="retry" width={18} height={18} /></button> : null}
        <span class="route-tools">
          {props.waveAvailable ? (
            <span class="route-mode" role="group" aria-label="Route mode">
              <button type="button" aria-pressed={mode === 'xc'} onClick={() => actions.mode?.('xc')}>XC</button>
              <button type="button" aria-pressed={mode === 'wave'} onClick={() => actions.mode?.('wave')}>Wave</button>
            </span>
          ) : null}
          <button type="button" class="route-tool route-touch" aria-label="Add turnpoints" title="Add turnpoints" aria-pressed={props.adding} data-highlight={props.firstRun && !props.adding ? '' : undefined} onClick={actions.add}><Glyph id="add-point" width={20} height={20} /></button>
          <button type="button" class="route-tool route-wide" aria-label="Draw" title="Draw the route" aria-pressed={props.drawing} onClick={actions.draw}><Glyph id="draw" width={18} height={18} /></button>
          {clear}
          <Download actions={actions} taskBlocked={props.taskBlocked} offlineSupported={props.offlineSupported ?? false} offline={props.offline ?? false} packable={props.packable ?? true} offlinePack={props.offlinePack ?? null} />
          <SizeButton sheet={sheet} onSheet={actions.sheet} />
          <details id="route-more" class="pop route-menu" onToggle={event => setMenuOpen((event.currentTarget as HTMLDetailsElement).open)}>
            <summary class="route-tool" aria-label="More route tools" title="More"><Glyph id="ellipsis" width={18} height={18} /></summary>
            <div class="route-pop pop-body">
              <Speed kmh={props.speedKmh} mode={props.speedMode ?? 'air'} units={units} onSpeed={actions.speed} onMode={m => actions.speedMode?.(m)} />
              <div class="route-grid" role="group" aria-label="Route tools">
                <Tool glyph="fit" label="Fit" onClick={actions.fit} />
                <Tool glyph="loop" label="Loop" title="Close the loop" disabled={props.points.length < 2 || closed(props.points)} onClick={actions.closeLoop} />
                <Tool glyph="reverse" label="Reverse" disabled={props.points.length < 2} onClick={actions.reverse} />
                <Tool glyph="copy" label="Copy" title="Copy coordinates" onClick={() => copyCoordinates(props.points, actions)} />
                <Tool glyph="draw" label="Draw" narrow onClick={actions.draw} />
                <Tool glyph="trash" label="Clear" narrow danger onClick={actions.clear} />
              </div>
              {menuOpen ? <Recent actions={actions} units={units} /> : null}
            </div>
          </details>
        </span>
      </header>
    </section>
  );
}

const PEEK_W = 180, PEEK_H = 18;

/** The route's ground as a filled silhouette `PEEK_W` × `PEEK_H`, broken where the ground is unknown, and its hazard runs as [x0, x1]. */
export function peekShape(profile: RouteProfile): { ground: string; hazards: [number, number][] } | null {
  const { groundAt, ground, samples, values } = profile, length = groundAt.at(-1) ?? 0;
  let low = Infinity, high = -Infinity;
  for (const m of ground) if (Number.isFinite(m)) { low = Math.min(low, m); high = Math.max(high, m); }
  if (!(length > 0) || low > high) return null;
  const x = (atM: number) => Math.round(atM / length * PEEK_W * 10) / 10;
  // The ground keeps under the top 8 px, the chevron's sky.
  const y = (m: number) => Math.round((PEEK_H - 1 - (m - low) / (high - low || 1) * (PEEK_H - 9)) * 10) / 10;
  // A point per pixel at most, and always the last.
  const step = Math.max(1, Math.ceil(groundAt.length / PEEK_W));
  let path = '', run: string[] = [], first = 0, last = 0;
  const close = () => { if (run.length > 1) path += `M${first} ${PEEK_H}L${run.join('L')}L${last} ${PEEK_H}Z`; run = []; };
  for (let k = 0; k < groundAt.length + step - 1; k += step) {
    const i = Math.min(k, groundAt.length - 1), m = ground[i]!;
    if (!Number.isFinite(m)) { close(); continue; }
    last = x(groundAt[i]!);
    if (!run.length) first = last;
    run.push(`${last} ${y(m)}`);
  }
  close();
  if (!path) return null;
  const hazards = hazardRuns(samples, values, length, profile.hazardSpans, profile.parent).map(([start, end]): [number, number] => [x(start), x(end)]);
  return { ground: path, hazards };
}

/**
 * The folded sheet's handle, between Undo and Close: an up chevron over a thumbnail of the route's ground with its
 * hazards. A tap or an upward swipe opens the profile. The summary carries it for keyboards
 * and screen readers.
 */
function PeekHandle({ profile, dim, onOpen }: { profile: RouteProfile | null; dim: boolean; onOpen(): void }) {
  const shape = profile ? peekShape(profile) : null, from = useRef<{ x: number; y: number } | null>(null), dragged = useRef(false);
  return (
    <button type="button" class="route-peek" aria-hidden="true" tabIndex={-1} title="Show the profile" data-dim={shape && dim ? '' : undefined} data-bare={shape ? undefined : ''}
      onMouseDown={event => event.preventDefault()}
      onPointerDown={event => { from.current = { x: event.clientX, y: event.clientY }; dragged.current = false; event.currentTarget.setPointerCapture?.(event.pointerId); }}
      onPointerUp={event => {
        const start = from.current;
        from.current = null;
        if (!start) return;
        const dy = event.clientY - start.y;
        // A swipe up opens; any other drag is no tap.
        dragged.current = Math.hypot(event.clientX - start.x, dy) > 10;
        if (dy < -20) onOpen();
      }}
      onPointerCancel={() => { from.current = null; }}
      onClick={() => { if (!dragged.current) onOpen(); dragged.current = false; }}>
      <svg class="route-peek-up" width="10" height="6" viewBox="0 0 10 6" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">
        <path d="M1.5 5 5 1.5 8.5 5" />
      </svg>
      {shape ? (
        <svg width={PEEK_W} height={PEEK_H} viewBox={`0 0 ${PEEK_W} ${PEEK_H}`} preserveAspectRatio="none">
          <path class="route-peek-ground" d={shape.ground} />
          {shape.hazards.map(([x0, x1]) => <rect key={x0} class="route-peek-hazard" x={x0} y={PEEK_H - 3} width={Math.max(2, x1 - x0)} height={3} />)}
        </svg>
      ) : null}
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
              aria-label={`Start ${time}${met && met !== 'none' ? `, ${CONDITION_WORD[met]}` : ''}${hazard && met !== 'hazard' ? ', hazard on part' : ''}`}
              onClick={() => onStart(item.frame)}>{item.minute ? time : hour}</button>
          );
        })}
      </div>
    </div>
  );
}
const CONDITION_WORD: Readonly<Record<Exclude<Condition, 'none'>, string>> = { hazard: 'hazard', nolift: 'no lift', low: 'low ceiling', unstable: 'unstable air', advisory: 'weather advisory', weak: 'weak lift', good: 'workable lift' };

/** One download button: the route's Offline switch, each file format, the page link, its QR code to hand the route over at launch, and XCTrack. */
function Download({ actions, taskBlocked, offlineSupported, offline, packable, offlinePack }: {
  actions: RouteActions; taskBlocked: boolean; offlineSupported: boolean; offline: boolean; packable: boolean; offlinePack: PackState | null;
}) {
  const [qr, setQr] = useState<string | null>(null);
  // A task waits for the turnpoint heights after the pop closes: the button runs the progress bar meanwhile.
  const [waiting, setWaiting] = useState(false);
  const save = (format: RouteFormat) => {
    if (TASK_FORMATS.has(format)) setWaiting(true);
    void saveAs(format, actions).finally(() => setWaiting(false));
  };
  const opened = (event: Event) => {
    if (!(event.currentTarget as HTMLDetailsElement).open) return;
    const link = location.href;
    void import('./route-export').then(({ qrSvg }) => setQr(qrSvg(link) ?? ''));
  };
  const kept = offline && packable;
  const status = kept ? offlinePack?.status ?? null : null;
  const dot = offlineSupported && (status === 'whole' || status === 'stopped') ? status : null;
  return (
    <details class="pop route-menu" onToggle={opened}>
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
          {(['xctsk', 'cup', 'gpx', 'kml'] as const).map(format => (
            <button key={format} type="button" title={taskBlocked && TASK_FORMATS.has(format) ? NO_HEIGHTS : `Download .${format}`} disabled={taskBlocked && TASK_FORMATS.has(format)}
              data-tone={taskBlocked && TASK_FORMATS.has(format) ? 'warn' : undefined} data-dismiss onClick={() => save(format)}>{`.${format}`}</button>
          ))}
        </div>
        <hr />
        {qr ? <img class="route-qr" alt="Route link QR code" width="176" height="176" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} /> : null}
        <button type="button" data-dismiss onClick={() => {
          void navigator.clipboard?.writeText(location.href).then(() => actions.hint('Link copied'), () => actions.hint('Couldn\'t copy the link'));
        }}><Glyph id="copy" width={16} height={16} />Copy link</button>
        <hr />
        <XcTrack actions={actions} blocked={taskBlocked} />
      </div>
    </details>
  );
}

/** Cycles the profile large, small, hidden. It sits in the pinned head, so it stays under the finger as the sheet grows upward. */
function SizeButton({ sheet, onSheet }: { sheet: Sheet; onSheet(next: Sheet): void }) {
  // Up from hidden to large; down from large to small to hidden.
  const grow = sheet === 'peek';
  return (
    <button type="button" class="route-tool route-size" data-grow={grow ? '' : undefined} aria-label={`Profile size: ${SHEET_WORD[sheet]}`} title={grow ? 'Show the profile' : 'Profile size'} onClick={() => onSheet(NEXT_SHEET[sheet])}>
      <svg width="18" height="18" viewBox="0 0 18 18" aria-hidden="true" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">
        <path d={grow ? 'M4 11.5 9 6.5l5 5' : 'M4 6.5 9 11.5l5-5'} />
        <path d={grow ? 'M3 3h12' : 'M3 15h12'} />
      </svg>
    </button>
  );
}

/**
 * Send to XCTrack, at the top of ⋯: a QR to scan on a desktop or an iPhone (XCTrack runs on Android); the app
 * link, the file to share and the QR on request on Android.
 */
function XcTrack({ actions, blocked }: { actions: RouteActions; blocked: boolean }) {
  const [open, setOpen] = useState(false), [qr, setQr] = useState<string | null>(null), [link, setLink] = useState<string | null>(null);
  // The task waits for the turnpoint heights, under the existing progress bar.
  const [waiting, setWaiting] = useState(false);
  // A tall menu scrolls: keep the button where the thumb left it as the body grows above.
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.scrollIntoView({ block: 'nearest' }); }, [open, qr, link]);
  const qrFirst = typeof matchMedia === 'function' && matchMedia(FINE_MEDIA).matches || /iPhone|iPad|iPod/.test(navigator.userAgent);
  const prepare = async (withQr: boolean) => {
    setWaiting(true);
    const waypoints = actions.waypoints(true), { qrSvg, xctrackLink, xctrackQrText } = await import('./route-export'), points = await waypoints;
    setWaiting(false);
    if (!points) { setOpen(false); actions.hint(NO_HEIGHTS); return; }
    setLink(xctrackLink(points));
    const text = withQr ? xctrackQrText(points) : null;
    if (text !== null) setQr(qrSvg(text) ?? '');
  };
  const share = async () => {
    const [{ routeFile }, points] = await Promise.all([import('./route-export'), actions.waypoints(true)]);
    if (!points) { setOpen(false); actions.hint(NO_HEIGHTS); return; }
    const file = routeFile('xctsk', points), shared = new File([file.text], file.name, { type: file.type });
    // A wait for the heights can outlast the tap's activation, which share needs: download instead.
    if (navigator.canShare?.({ files: [shared] })) await navigator.share({ files: [shared] }).catch((error: unknown) => {
      if ((error as Error | null)?.name === 'NotAllowedError') void saveAs('xctsk', actions);
    });
    else void saveAs('xctsk', actions);
  };
  return (
    <>
      {open && !waiting ? (
        <div class="route-xctrack">
          {qr ? <img class="route-qr" alt="XCTrack task QR code" width="200" height="200" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} />
            : qr === '' ? <p class="route-pop-note">Too many turnpoints</p> : null}
          {!qrFirst && link ? <a class="route-pop-action" href={link} target="_blank" rel="noopener noreferrer">Open in XCTrack</a> : null}
          {!qrFirst ? <button type="button" class="route-pop-action" onClick={() => void share()}>Share .xctsk</button> : null}
          {!qrFirst && qr === null ? <button type="button" class="route-pop-action" onClick={() => void prepare(true)}>QR code</button> : null}
        </div>
      ) : null}
      <button ref={button} type="button" class="route-send" aria-expanded={open} aria-busy={waiting} disabled={blocked} data-tone={blocked ? 'warn' : undefined} title={blocked ? NO_HEIGHTS : undefined}
        onClick={() => { const next = !open; setOpen(next); setQr(null); if (next) void prepare(qrFirst); }}>
        <Glyph id="qr" width={18} height={18} /> Send to XCTrack
        {waiting ? <span class="route-progress" data-run /> : null}
      </button>
    </>
  );
}

/** Cruise speed presets, km/h or mph as shown: the usual average speeds of a cross-country flight. */
const SPEED_PRESETS: Readonly<Record<UnitSystem, readonly number[]>> = { metric: [15, 20, 25, 30, 40], imperial: [10, 12, 15, 20, 25] };

/** Cruise speed: Air|Ground mode toggle, − / + a shown unit, and 5–80 km/h presets. */
function Speed({ kmh, mode, units, onSpeed, onMode }: { kmh: number; mode: SpeedMode; units: UnitSystem; onSpeed(kmh: number): void; onMode(mode: SpeedMode): void }) {
  const unit = units === 'imperial' ? MPH : 1, shown = Math.round(kmh / unit);
  return (
    <div class="route-speed" role="group" aria-label={mode === 'ground' ? 'Ground average speed' : 'Still-air average speed'}>
      <div class="route-speed-head">
        <span class="route-speed-mode" role="group" aria-label="Speed mode">
          <button type="button" aria-pressed={mode === 'air'} onClick={() => onMode('air')}>Air</button>
          <button type="button" aria-pressed={mode === 'ground'} onClick={() => onMode('ground')}>Ground</button>
        </span>
        <button type="button" aria-label="Slower" onClick={() => onSpeed((shown - 1) * unit)}>−</button>
        <output>{speedText(kmh, units)}</output>
        <button type="button" aria-label="Faster" onClick={() => onSpeed((shown + 1) * unit)}>+</button>
      </div>
      <div class="route-chips">
        {SPEED_PRESETS[units].map(value => <button key={value} type="button" aria-pressed={shown === value} onClick={() => onSpeed(value * unit)}>{value}</button>)}
      </div>
    </div>
  );
}

const SCENARIO_IDS: readonly SensitivityId[] = ['delay30', 'delay60', 'slower'];
const scenarioTag = (id: SensitivityId, units: UnitSystem): string =>
  id === 'delay30' ? '+30m' : id === 'delay60' ? '+60m' : units === 'imperial' ? '−3 mph' : '−5 km/h';

/** Compact 1-row ±15m start-time stepping and 3-pill sensitivity strip inside `#route-profile`. */
function SensitivityRow({ profile, open, scenarios, stale, units, timeZone, coarse, canStepEarlier, canStepLater, onStep, onPreview }: {
  profile: RouteProfile;
  open: boolean;
  scenarios: readonly SensitivityScenario[] | null;
  stale: boolean;
  units: UnitSystem;
  timeZone: string;
  coarse: boolean;
  canStepEarlier: boolean;
  canStepLater: boolean;
  onStep(deltaMin: number): void;
  onPreview(atM: number | null): void;
}) {
  const [activeId, setActiveId] = useState<SensitivityId | null>(null);
  const hadPreview = useRef(false), previewCb = useRef(onPreview);
  previewCb.current = onPreview;
  // Reset preview & map cursor on route/start/speed change, re-read, or sheet collapse, while preserving it across async wind/parent updates.
  useEffect(() => {
    setActiveId(null);
    if (hadPreview.current) { hadPreview.current = false; previewCb.current(null); }
  }, [profile.samples, open]);
  useEffect(() => {
    if (!stale) return;
    setActiveId(null);
    if (hadPreview.current) { hadPreview.current = false; previewCb.current(null); }
  }, [stale]);
  useEffect(() => () => { if (hadPreview.current) { hadPreview.current = false; previewCb.current(null); } }, []);
  const list: readonly SensitivityScenario[] = scenarios ?? SCENARIO_IDS.map(id => ({ id, available: false }));
  const active = open && !stale && activeId ? list.find((item): item is Extract<SensitivityScenario, { available: true }> => item.id === activeId && item.available) ?? null : null;
  const toggle = (item: Extract<SensitivityScenario, { available: true }>) => {
    const next = activeId === item.id ? null : item.id;
    setActiveId(next);
    hadPreview.current = next !== null;
    onPreview(next ? item.focusAtM : null);
  };
  const activeBadge = active ? verdictBadge(active.verdict, units) : null;
  const length = profile.cumulative.at(-1) ?? 0;
  const activeUnknown = !!active && (active.stalled || active.unforecastM > length / 2);
  const activeRough = !!active && !activeUnknown && roughArrival(active.unforecastM, length);
  return (
    <div class="route-sensitivity" role="group" aria-label="Start sensitivity" aria-busy={stale ? 'true' : undefined}>
      <div class="route-sens-row">
        <div class="route-step-group">
          <button type="button" class="route-step-btn" aria-label="15 minutes earlier" disabled={stale || !canStepEarlier} onClick={() => onStep(-15)}>−15m</button>
          <button type="button" class="route-step-btn" aria-label="15 minutes later" disabled={stale || !canStepLater} onClick={() => onStep(15)}>+15m</button>
        </div>
        <div class="route-sens-pills">
          {list.map(item => {
            const tag = scenarioTag(item.id, units);
            if (!item.available) {
              return <button key={item.id} type="button" class="route-sens-pill" data-scenario={item.id} data-unavailable="" disabled aria-label={`${tag}: unavailable`}><span>{tag}</span><span>—</span></button>;
            }
            const badge = verdictBadge(item.verdict, units);
            return (
              <button key={item.id} type="button" class="route-sens-pill" data-scenario={item.id} data-tone={badge.tone}
                disabled={stale} aria-pressed={!stale && activeId === item.id} aria-label={`${tag}: ${badge.label}`} title={`${tag} · ${badge.label}`}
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
          <span>{scenarioTag(active.id, units)}</span>
          {active.limitingLeg !== null ? <span>{`Leg ${active.limitingLeg + 1}`}</span> : null}
          {active.focusAtM !== null ? <span>{distanceText(active.focusAtM, units)}</span> : null}
          <span class="route-sens-val"><Glyph id={activeBadge.glyph} width={12} height={12} />{activeBadge.figure ?? activeBadge.label}</span>
          <span class="route-sens-preview-eta">{activeUnknown ? '—' : formatArrival(active.startMs, active.arrivalMs - active.startMs, active.speedMode, timeZone, activeRough, coarse || (active.stepHours ?? 1) > 1)}</span>
        </div>
      ) : null}
    </div>
  );
}

/** One route tool: its glyph over a one-word label. */
function Tool({ glyph, label, title, disabled, narrow, danger, onClick }: { glyph: GlyphId; label: string; title?: string; disabled?: boolean; narrow?: boolean; danger?: boolean; onClick(): void }) {
  return (
    <button type="button" class={narrow ? 'route-narrow' : undefined} data-danger={danger ? '' : undefined} title={title ?? label} disabled={disabled} data-dismiss onClick={onClick}>
      <Glyph id={glyph} width={22} height={22} /><span>{label}</span>
    </button>
  );
}

/** The last turnpoint back on the first: the route is a loop already. */
const closed = (points: readonly Turnpoint[]) => points.length > 2 && points[0]!.lat === points.at(-1)!.lat && points[0]!.lon === points.at(-1)!.lon;

/** When a recent route closed: today's clock time, else the weekday. */
function savedWhen(ms: number | null): string {
  if (ms === null) return '';
  const at = new Date(ms), now = new Date();
  return at.toDateString() === now.toDateString() ? at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : now.getTime() - ms < 6 * 86_400_000 ? WEEKDAYS[at.getDay()]! : at.toLocaleDateString([], { day: 'numeric', month: 'short' });
}

/** Routes closed lately: the launch it starts on, its length and turnpoints, and when; a tap brings it back. */
function Recent({ actions, units }: { actions: RouteActions; units: UnitSystem }) {
  const routes = actions.recent();
  if (!routes.length) return null;
  return (
    <div class="route-recent" role="group" aria-label="Recent routes">
      <span class="route-pop-label">Recent</span>
      {routes.map((route, i) => {
        const length = cumulativeM(route.points).at(-1) ?? 0, turnpoints = Math.max(0, route.points.length - 2), start = route.points[0]!;
        const name = route.name ?? `${Math.abs(start.lat).toFixed(2)}°${start.lat < 0 ? 'S' : 'N'} ${Math.abs(start.lon).toFixed(2)}°${start.lon < 0 ? 'W' : 'E'}`;
        return (
          <button key={i} type="button" data-dismiss onClick={() => actions.openRecent(route.points)}>
            <span class="route-recent-start" aria-hidden="true"><Glyph id={closed(route.points) ? 'loop' : 'play'} width={12} height={12} /></span>
            <span class="route-recent-name">{name}</span>
            <span class="route-recent-meta">{distanceText(length, units)}{turnpoints ? ` · ${turnpoints} TP` : ''}</span>
            <span class="route-recent-when">{savedWhen(route.savedMs)}</span>
          </button>
        );
      })}
    </div>
  );
}
