import { formatAltitude, type UnitSystem } from '@av/client';
import { displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { StarFactor } from '@av/soaring';
import { useEffect, useLayoutEffect, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import { cardHour, HAZARD_WORD } from '../point/point-card';
import { FINE_MEDIA, SIDE_PANEL_MEDIA } from '../../platform/layout';
import { Glyph } from '../../ui/glyphs';
import { cumulativeM, distanceText, flightMs, type Turnpoint } from './route-model';
import { roundShown, RouteProfileChart, type RouteProfile } from './route-profile';
import { CONDITION_COLOUR, type Condition, type Verdict } from './route-reading';
import type { RouteFormat, Waypoint } from './route-export';

export type { RouteProfile };

/** How much of the strip shows: the head, the head and the profile, or a taller profile. */
export type Sheet = 'peek' | 'half' | 'full';
/** The size button steps large, small, min and round again. */
const NEXT_SHEET: Readonly<Record<Sheet, Sheet>> = { full: 'half', half: 'peek', peek: 'full' };
const SHEET_WORD: Readonly<Record<Sheet, string>> = { full: 'large', half: 'small', peek: 'hidden' };

interface RouteActions {
  undo(): void;
  draw(): void;
  add(): void;
  recent(): readonly (readonly Turnpoint[])[];
  openRecent(route: readonly Turnpoint[]): void;
  closeLoop(): void;
  reverse(): void;
  clear(): void;
  fit(): void;
  speed(step: number): void;
  scrub(atM: number | null): void;
  sheet(next: Sheet): void;
  /** Starts the route at frame `id`. */
  startAt(id: string): void;
  close(): void;
  hint(text: string): void;
  link(): string;
  /** The turnpoints with names and ground heights, for export. */
  waypoints(): Promise<Waypoint[]>;
}

interface StripProps {
  readonly points: readonly Turnpoint[];
  readonly profile: RouteProfile | null;
  readonly verdict: Verdict | null;
  readonly loading: boolean;
  readonly speedKmh: number;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  readonly timeZone: string;
  readonly drawing: boolean;
  /** Add mode: the aim is over the map. */
  readonly adding: boolean;
  readonly canUndo: boolean;
  readonly sheet: Sheet;
  readonly hours: Hours;
  readonly selectedFrame: string | null;
  /** The worst condition from each start hour, or null while it loads. */
  readonly hourConditions: readonly { condition: Condition; hazard: boolean }[] | null;
  /** The hour colours are for the route before the last edit; a new read is under way. */
  readonly hoursStale: boolean;
  readonly actions: RouteActions;
}

interface Hours {
  readonly day: string | null;
  readonly days: readonly { key: string; weekday: number; frame: string }[];
  readonly hours: readonly { frame: string; hour: number }[];
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

/** Downloads the route as `format`, loading the export chunk on first use. */
async function saveAs(format: RouteFormat, actions: RouteActions): Promise<void> {
  const points = actions.waypoints(), { download, routeFile } = await import('./route-export');
  download(routeFile(format, await points));
}
const speedText = (kmh: number, units: UnitSystem) => units === 'imperial' ? `${Math.round(kmh / 1.609344)} mph` : `${kmh} km/h`;

type GlyphId = Parameters<typeof Glyph>[0]['id'];
/** The head's badge for a verdict: a glyph, a figure where one helps, a tone, and the words for a screen reader. */
function verdictBadge(verdict: Verdict, units: UnitSystem): { glyph: GlyphId; figure: string | null; tone: string; label: string } {
  const altitude = (m: number) => formatAltitude(roundShown(m, units), units);
  switch (verdict.kind) {
    case 'hazard': return { glyph: HAZARD_GLYPH[verdict.factor] ?? 'warn', figure: null, tone: 'hazard', label: HAZARD_WORD[verdict.factor] ?? 'Hazard' };
    case 'headwind': {
      const speed = `${displayedWindSpeed(-verdict.mps, units) ?? 0}`;
      return { glyph: 'wind-mini', figure: `−${speed}`, tone: 'warn', label: `Headwind ${speed} ${windSpeedUnitLabel(units)} on leg ${verdict.leg + 1}` };
    }
    case 'nolift': return { glyph: 'climb', figure: '0', tone: 'muted', label: 'No lift' };
    case 'low': return { glyph: 'ground', figure: altitude(verdict.clearanceM), tone: 'warn', label: `Ceiling ${altitude(verdict.clearanceM)} above ground` };
    case 'weak': return { glyph: 'climb', figure: null, tone: 'weak', label: 'Weak lift' };
    case 'none': return { glyph: 'info', figure: null, tone: 'muted', label: 'No forecast' };
    case 'ceiling': return { glyph: 'lift', figure: altitude(verdict.m), tone: 'good', label: `Top of lift ${altitude(verdict.m)}` };
  }
}

/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance. */
const HAZARD_GLYPH: Partial<Record<StarFactor, GlyphId>> = {
  storm: 'rain', storms: 'rain', 'storm-nearby': 'rain', showers: 'rain', rain: 'rain', gusts: 'wind', 'wind-low': 'wind', 'wind-aloft': 'wind'
};

/** Copies the turnpoints as "lat, lon" lines for pasting elsewhere. */
function copyCoordinates(points: readonly Turnpoint[], actions: RouteActions): void {
  const text = points.map(point => `${point.lat.toFixed(5)}, ${point.lon.toFixed(5)}${point.name ? ` ${point.name}` : ''}`).join('\n');
  void navigator.clipboard?.writeText(text).then(() => actions.hint('Coordinates copied'), () => actions.hint('Couldn\'t copy'));
}

/**
 * The planner's sheet: the head (verdict, distance, times, Undo, ⋯, close) pinned at the bottom, and above it
 * the profile at the height the pilot picked. Resizing grows the sheet upward, so no head control moves.
 */
export function RouteStrip(props: StripProps) {
  const { profile, units, actions, sheet } = props;
  const fresh = profile && profile.points === props.points ? profile : null;
  // The distance follows the line at once; the profile and times wait for the forecast, the last one kept, faded.
  const length = props.points.length > 1 ? cumulativeM(props.points).at(-1) ?? null : null;
  const [start, end] = fresh ? [cardHour(fresh.startMs, props.timeZone), cardHour(fresh.startMs + flightMs(fresh.cumulative, length ?? 0, fresh.speedMps, fresh.legSpeedMps), props.timeZone)] : ['', ''];
  const badge = fresh && props.verdict ? verdictBadge(props.verdict, units) : null;
  // The last open height, so the head's tap brings back what the pilot chose.
  const opened = useRef<Sheet>(sheet === 'peek' ? 'half' : sheet);
  if (sheet !== 'peek') opened.current = sheet;
  const clear = <button type="button" class="route-tool route-wide" aria-label="Clear the route" title="Clear" onClick={actions.clear}><Glyph id="trash" width={18} height={18} /></button>;
  return (
    <section id="route-strip" class="route-strip glass" aria-label="Route" data-sheet={sheet} data-loading={(props.loading && !fresh?.pending) || !fresh ? '' : undefined}>
      {/* Undo and close sit in the top corners: neither changes the sheet's height, so neither moves under the finger. */}
      <div class="route-top">
        <button type="button" class="route-close" aria-label="Undo" title="Undo (Ctrl+Z)" aria-keyshortcuts="Control+Z" disabled={!props.canUndo} onClick={actions.undo}><Glyph id="undo" width={16} height={16} /></button>
        <button type="button" class="route-close" aria-label="Close the route" title="Close" onClick={actions.close}><Glyph id="close" width={12} height={12} /></button>
      </div>
      <div id="route-profile" class="route-body" hidden={sheet === 'peek'}>
        {profile ? <RouteProfileChart profile={profile} units={units} reference={props.reference} timeZone={props.timeZone} tall={sheet === 'full' && !matchMedia(SIDE_PANEL_MEDIA).matches} onScrub={actions.scrub} />
          : <div class="route-profile" data-empty aria-busy="true" />}
        {props.drawing ? <button type="button" class="route-note" aria-label="Stop drawing" title="Stop drawing" onClick={actions.draw}><Glyph id="draw" width={28} height={28} /><Glyph id="close" width={12} height={12} /></button> : null}
        <HourRow hours={props.hours} selected={props.selectedFrame} conditions={props.hourConditions} stale={props.hoursStale} onStart={actions.startAt} />
      </div>
      <header class="route-head">
        <button type="button" class="route-summary" aria-expanded={sheet !== 'peek'} aria-controls="route-profile"
          aria-label={`${sheet === 'peek' ? 'Show' : 'Hide'} the profile: ${badge ? `${badge.label}, ` : ''}${length === null ? 'loading' : distanceText(length, units)}${start ? `, ${start} to ${end}` : ''}`}
          title={sheet === 'peek' ? 'Show the profile' : 'Hide the profile'} onClick={() => actions.sheet(sheet === 'peek' ? opened.current : 'peek')}>
          {badge ? <span class="route-verdict" data-tone={badge.tone} title={badge.label} style={badge.tone === 'good' ? { '--swatch-bg': CONDITION_COLOUR.good } : undefined}><Glyph id={badge.glyph} width={16} height={16} />{badge.figure}</span> : null}
          <span class="route-distance">{length === null ? '…' : distanceText(length, units)}</span>
          {start ? <span class="route-times"><span class="route-start">{`${start} → `}</span>{end}</span> : null}
        </button>
        <span class="route-tools">
          <button type="button" class="route-tool route-touch" aria-label="Add turnpoints" title="Add turnpoints" aria-pressed={props.adding} onClick={actions.add}><Glyph id="add-point" width={20} height={20} /></button>
          <button type="button" class="route-tool route-wide" aria-label="Draw" title="Draw the route" aria-pressed={props.drawing} onClick={actions.draw}><Glyph id="draw" width={18} height={18} /></button>
          {clear}
          <Download actions={actions} />
          <SizeButton sheet={sheet} onSheet={actions.sheet} />
          <details id="route-more" class="pop route-menu">
            <summary class="route-tool" aria-label="More route tools" title="More"><Glyph id="ellipsis" width={18} height={18} /></summary>
            {/* The menu opens upward from ⋯: Send sits at the bottom, nearest the thumb, and its body opens above it. */}
            <div class="route-pop">
              <button type="button" class="route-clear route-narrow" data-dismiss onClick={actions.clear}><Glyph id="trash" width={16} height={16} />Clear</button>
              <hr class="route-narrow" />
              <div class="route-speed">
                <button type="button" aria-label="Slower" onClick={() => actions.speed(-1)}>−</button>
                <span>{speedText(props.speedKmh, units)}</span>
                <button type="button" aria-label="Faster" onClick={() => actions.speed(1)}>+</button>
              </div>
              <hr />
              <div class="route-row">
                <button type="button" class="route-narrow" data-dismiss onClick={actions.draw}>Draw</button>
                <button type="button" data-dismiss onClick={actions.fit}>Fit</button>
                <button type="button" data-dismiss onClick={actions.closeLoop}>Close loop</button>
                <button type="button" data-dismiss onClick={actions.reverse}>Reverse</button>
              </div>
              <div class="route-row">
                <button type="button" data-dismiss onClick={() => copyCoordinates(props.points, actions)}>Copy coordinates</button>
              </div>
              <Recent actions={actions} units={units} />
            </div>
          </details>
        </span>
      </header>
    </section>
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
        <div class="route-day-pop">
          {hours.days.map(item => (
            <button key={item.key} type="button" aria-pressed={item === day} data-dismiss onClick={() => onStart(item.frame)}>{WEEKDAYS[item.weekday]}</button>
          ))}
        </div>
      </details>
      <div class="route-hour-chips" ref={row}>
        {hours.hours.map((item, i) => {
          const met = conditions?.[i]?.condition, hazard = conditions?.[i]?.hazard;
          return (
            <button key={item.frame} type="button" class="route-hour-chip" aria-pressed={item.frame === selected}
              data-condition={met ?? undefined} data-hazard={hazard && met !== 'hazard' ? '' : undefined} style={met && met !== 'none' ? { '--swatch-bg': CONDITION_COLOUR[met] } : undefined}
              aria-label={`Start ${String(item.hour).padStart(2, '0')}:00${met && met !== 'none' ? `, ${CONDITION_WORD[met]}` : ''}${hazard && met !== 'hazard' ? ', hazard on part' : ''}`}
              onClick={() => onStart(item.frame)}>{String(item.hour).padStart(2, '0')}</button>
          );
        })}
      </div>
    </div>
  );
}
const CONDITION_WORD: Readonly<Record<Exclude<Condition, 'none'>, string>> = { hazard: 'hazard', nolift: 'no lift', low: 'low ceiling', weak: 'weak lift', good: 'workable lift' };

/** One download button: each file format, the page link, its QR code to hand the route over at launch, and XCTrack. */
function Download({ actions }: { actions: RouteActions }) {
  const [qr, setQr] = useState<string | null>(null);
  const opened = (event: Event) => {
    if (!(event.currentTarget as HTMLDetailsElement).open) return;
    const link = actions.link();
    void import('./route-export').then(({ linkQrSvg }) => setQr(linkQrSvg(link) ?? ''));
  };
  return (
    <details class="pop route-menu" onToggle={opened}>
      <summary class="route-tool" aria-label="Download or share" title="Download"><Glyph id="download" width={18} height={18} /></summary>
      <div class="route-pop">
        <div class="route-row" role="group" aria-label="Download">
          {(['xctsk', 'cup', 'gpx', 'kml'] as const).map(format => (
            <button key={format} type="button" title={`Download .${format}`} data-dismiss onClick={() => void saveAs(format, actions)}>{`.${format}`}</button>
          ))}
        </div>
        <hr />
        {qr ? <img class="route-qr" alt="Route link QR code" width="176" height="176" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} /> : null}
        <button type="button" data-dismiss onClick={() => {
          void navigator.clipboard?.writeText(actions.link()).then(() => actions.hint('Link copied'), () => actions.hint('Couldn\'t copy the link'));
        }}><Glyph id="copy" width={16} height={16} />Copy link</button>
        <hr />
        <XcTrack actions={actions} />
      </div>
    </details>
  );
}

/** Cycles the profile large, small, hidden. It sits in the pinned head, so it stays under the finger as the sheet grows upward. */
function SizeButton({ sheet, onSheet }: { sheet: Sheet; onSheet(next: Sheet): void }) {
  // Up from hidden to large; down from large to small to hidden.
  const grow = sheet === 'peek';
  return (
    <button type="button" class="route-tool" aria-label={`Profile size: ${SHEET_WORD[sheet]}`} title="Profile size" onClick={() => onSheet(NEXT_SHEET[sheet])}>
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
function XcTrack({ actions }: { actions: RouteActions }) {
  const [open, setOpen] = useState(false), [qr, setQr] = useState<string | null>(null), [link, setLink] = useState<string | null>(null);
  // A tall menu scrolls: keep the button where the thumb left it as the body grows above.
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => { button.current?.scrollIntoView({ block: 'nearest' }); }, [open, qr, link]);
  const qrFirst = typeof matchMedia === 'function' && matchMedia(FINE_MEDIA).matches || /iPhone|iPad|iPod/.test(navigator.userAgent);
  const prepare = async (withQr: boolean) => {
    const waypoints = actions.waypoints(), { xctrackLink, xctrackQrSvg } = await import('./route-export'), points = await waypoints;
    setLink(xctrackLink(points));
    if (withQr) setQr(xctrackQrSvg(points) ?? '');
  };
  const share = async () => {
    const [{ routeFile }, points] = await Promise.all([import('./route-export'), actions.waypoints()]);
    const file = routeFile('xctsk', points), shared = new File([file.text], file.name, { type: file.type });
    if (navigator.canShare?.({ files: [shared] })) await navigator.share({ files: [shared] }).catch(() => undefined);
    else void saveAs('xctsk', actions);
  };
  return (
    <>
      {open ? (
        <div class="route-xctrack">
          {qr ? <img class="route-qr" alt="XCTrack task QR code" width="200" height="200" src={`data:image/svg+xml;utf8,${encodeURIComponent(qr)}`} />
            : qr === '' ? <p class="route-pop-note">Too many turnpoints for a QR code</p> : null}
          {qr ? <p class="route-pop-note">Scan in XCTrack</p> : null}
          {!qrFirst && link ? <a class="route-pop-action" href={link} target="_blank" rel="noopener noreferrer">Open in XCTrack</a> : null}
          {!qrFirst ? <button type="button" class="route-pop-action" onClick={() => void share()}>Share .xctsk</button> : null}
          {!qrFirst && qr === null ? <button type="button" class="route-pop-action" onClick={() => void prepare(true)}>QR code</button> : null}
        </div>
      ) : null}
      <button ref={button} type="button" class="route-send" aria-expanded={open} onClick={() => { const next = !open; setOpen(next); setQr(null); if (next) void prepare(qrFirst); }}>
        <Glyph id="qr" width={18} height={18} /> Send to XCTrack
      </button>
    </>
  );
}

/** Routes closed lately, each as its outline and length; a tap brings it back. */
function Recent({ actions, units }: { actions: RouteActions; units: UnitSystem }) {
  const routes = actions.recent();
  if (!routes.length) return null;
  return (
    <div class="route-row route-recent" role="group" aria-label="Recent routes">
      {routes.map((route, i) => {
        const length = cumulativeM(route).at(-1) ?? 0, label = distanceText(length, units);
        return (
          <button key={i} type="button" aria-label={`Recent route, ${label}`} data-dismiss onClick={() => actions.openRecent(route)}>
            <svg viewBox="0 0 40 24" width="40" height="24" aria-hidden="true"><path d={routeShape(route, 40, 24, 3)} /></svg>
            <span>{label}</span>
          </button>
        );
      })}
    </div>
  );
}

/** A route's outline fitted into `w`×`h` with `pad`, north up. */
function routeShape(route: readonly Turnpoint[], w: number, h: number, pad: number): string {
  const k = Math.cos((route[0]?.lat ?? 0) * Math.PI / 180), xs = route.map(p => p.lon * k), ys = route.map(p => -p.lat);
  const x0 = Math.min(...xs), y0 = Math.min(...ys), span = Math.max(Math.max(...xs) - x0, Math.max(...ys) - y0) || 1;
  const s = Math.min(w, h) - pad * 2, ox = (w - (Math.max(...xs) - x0) / span * s) / 2, oy = (h - (Math.max(...ys) - y0) / span * s) / 2;
  return route.map((_, i) => `${i ? 'L' : 'M'}${(ox + (xs[i]! - x0) / span * s).toFixed(1)} ${(oy + (ys[i]! - y0) / span * s).toFixed(1)}`).join('');
}
