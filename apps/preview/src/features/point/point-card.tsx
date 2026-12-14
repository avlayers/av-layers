import { formatAltitude, formatClimbRate, timeZoneOffsetMinutesAt, type PointCardStars, type PointCardValues, type UnitSystem } from '@av/client';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { launchPack, packStates, type PackState } from '../../app/pack-wiring';
import type { PreviewCommands } from '../../app/preview-commands';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph } from '../../ui/glyphs';
import { themeOption, type MapTheme } from '../../themes/registry';
import { bandSwatches, starFigure, starSwatch } from '../controls/legend-model';
import { POINT_ACTIONS, type PointActionId } from './point-actions';
import { climbSwatch, windSwatch, type Swatch } from './tier-colours';
import { hazardItems } from './hazard-items';
import { dayStrip, mapHours, STRIP_FIRST_HOUR, STRIP_HOURS } from './day-strip';
import type { PointHour } from './point-session';
import type { CardAirspace } from '@av/windgram/airspace';
import { GUST_OFF_KMH, LAUNCH_GREEN, leeSide, sectorLevel, STRONG_MPS } from '../sites/launch-fit';
import { formatWind } from '../sites/site-search';

/** A press this long on an icon action names it (field-row's long press). */
const PRESS_MS = 400;
const COMPASS_WORDS: Record<string, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west'
};

/** The card's hour, "15:00", on the map's clock so it reads like the dock. */
export function cardHour(validMs: number, timeZone: string): string {
  return new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * 60_000).toISOString().slice(11, 16);
}
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const cardWeekday = (validMs: number, timeZone: string): string => WEEKDAYS[new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * 60_000).getUTCDay()]!;

const speed = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');
/** The dial's face once the launch gust puts launches off. */
const HAZARD_SWATCH: Swatch = { bg: 'var(--av-hazard)', ink: '#ffffff' };
const gustSpeed = (mps: number, units: UnitSystem): string => String(displayedGustSpeed(mps, units) ?? '–');
/** A height that may sit below its reference, with a true minus. */
const signed = (metres: number | null, units: UnitSystem): string => formatAltitude(metres, units).replace('—', '–').replace('-', '−');


/** An undecided storm level, in its own words (the missing-data cap's word names other checks too). */
const NO_STORM_DATA = 'No storm data';

/** The hour's verdict line: its stars, or its hazard, and the weather flags as glyphs. */
export function Verdict({ stars }: { stars: PointCardStars | null | undefined }) {
  if (!stars) return null;
  // Unrated hours keep only the cell's storm, so a red ring always has its reason; a storm level the build could not decide shows as missing.
  const hazard = stars.status === 'hazard', items = hazardItems(stars);
  // Interim: "No storm data" borrows the hazard `warn` glyph until A2 brings a muted `unchecked` glyph for a check that could not be made.
  // Not at night, when no storm is rated.
  if (stars.missing.includes('storm') && stars.factor !== 'night'
    && !items.some(item => item.glyph === 'storm' || item.glyph === 'warn')) items.push({ glyph: 'warn', word: NO_STORM_DATA });
  const words = items.map(item => item.word).join(' · ');
  return (
    <>
      {/* What limits the stars, in words, in the title and the label; a tap on the line hints the hour's text. */}
      {!hazard && stars.stars !== null && stars.stars >= 0.5 ? <span class="point-stars" role="img" aria-label={stars.text} title={stars.text}>{starFigure(stars.stars)}★</span> : null}
      {items.length ? (
        <span class="point-hazard" data-hazard={hazard ? '' : undefined} role="img" aria-label={words} title={words}>
          {items.map(item => <Glyph key={item.glyph} id={item.glyph} width={14} height={14} stroke-width="2.2" />)}
        </span>
      ) : null}
    </>
  );
}

/**
 * The airspace over the point, as a VFR chart prints it: its class (⊘ for no-go, dashed for danger), filled when the
 * point is in it, then ceiling over floor as published and `+n` more. A tap opens the Windgram, which draws them all,
 * unless the card's actions are off.
 */
function AirspaceBox({ airspace, theme, onOpen }: { airspace: CardAirspace; theme: MapTheme; onOpen: (() => void) | null }) {
  const { kind, cls, inside, top, bottom, tags } = airspace, { airspaceControl, airspaceNoGo } = themeOption(theme).basemap;
  if (airspace.unknown) {
    return (
      <button type="button" class="point-airspace" title="Airspace didn't load" aria-label="Airspace didn't load" aria-disabled={onOpen ? undefined : 'true'}
        style={{ '--swatch-bg': 'var(--av-text-muted)' }} onClick={event => { event.stopPropagation(); onOpen?.(); }}>
        <span class="point-airspace-badge">?</span>
      </button>
    );
  }
  return (
    <button type="button" class="point-airspace" title={tags.join('\n')} aria-label={`Airspace ${top} over ${bottom}: ${tags.join(', ')}`} aria-disabled={onOpen ? undefined : 'true'}
      style={{ '--swatch-bg': kind === 'ctl' ? airspaceControl : airspaceNoGo }} onClick={event => { event.stopPropagation(); onOpen?.(); }}>
      <span class="point-airspace-badge" data-inside={inside ? '' : undefined} data-kind={kind}>
        {kind === 'ctl' ? cls : <Glyph id="no-go" width={11} height={11} stroke-width="2.4" />}
      </span>
      <span class="point-airspace-box"><span>{top}</span><span>{bottom}</span></span>
      {tags.length > 1 ? <span class="point-airspace-more">+{tags.length - 1}</span> : null}
    </button>
  );
}

/**
 * The selected hour's local day, 06 to 21: a cell per hour in the map's star colours, hazard hours hatched, runs of 3★
 * or more bracketed and the selected hour ringed. Pressing or dragging along it selects the hour under the finger.
 */
function DayStrip({ hours, validMs, timeZone, theme, onHour }: { hours: readonly PointHour[]; validMs: number; timeZone: string; theme: MapTheme; onHour: PreviewCommands['selectFrameId'] }) {
  const strip = dayStrip(hours, validMs, timeZone), swatches = bandSwatches('star-rating', theme), { colors } = swatches;
  const pick = (event: PointerEvent, history: 'push' | 'replace') => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const id = strip.picks[Math.min(STRIP_HOURS - 1, Math.max(0, Math.floor((event.clientX - box.left) / box.width * STRIP_HOURS)))];
    if (id) onHour(id, history);
  };
  const step = (event: KeyboardEvent) => {
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    // A step with no hour that way leaves the key unhandled.
    for (let i = strip.from + by; by && i >= 0 && i < STRIP_HOURS; i += by) {
      const id = strip.cells[i]?.id;
      if (id) { event.preventDefault(); event.stopPropagation(); onHour(id, 'replace'); return; }
    }
  };
  const fill = (stars: PointHour['stars']) => starSwatch(stars, swatches);
  const at = (cell: number) => `${cell / STRIP_HOURS * 100}%`;
  return (
    <div class="point-day" role="slider" tabIndex={0} aria-label="Hour" aria-valuemin={STRIP_FIRST_HOUR} aria-valuemax={STRIP_FIRST_HOUR + STRIP_HOURS - 1}
      aria-valuenow={strip.selected < 0 ? undefined : STRIP_FIRST_HOUR + strip.selected} aria-valuetext={cardHour(validMs, timeZone)}
      onPointerDown={event => { event.currentTarget.setPointerCapture(event.pointerId); pick(event, 'push'); }}
      onPointerMove={event => { if (event.currentTarget.hasPointerCapture(event.pointerId)) pick(event, 'replace'); }}
      onKeyDown={step}>
      {strip.windows.map(([first, last]) => <span key={first} class="point-day-window" style={{ '--at': at(first), '--span': at(last - first + 1), '--swatch-bg': colors[3] }} />)}
      <span class="point-day-cells">
        {strip.cells.map((cell, i) => <span key={i} class="point-day-cell" data-selected={i === strip.selected ? '' : undefined} style={{ '--swatch-bg': fill(cell.stars) }} />)}
      </span>
      <span class="point-day-hours" aria-hidden="true">
        {[9, 12, 15, 18].map(hour => <span key={hour} style={{ '--at': at(hour - STRIP_FIRST_HOUR + 0.5) }}>{hour}</span>)}
      </span>
    </div>
  );
}

/** A value on the Windgram's colour for it. */
const Pill = ({ text, swatch }: { text: string; swatch: Swatch | null }) =>
  <span class="tier-pill" style={swatch ? { '--swatch-bg': swatch.bg, '--swatch-ink': swatch.ink } : undefined}>{text}</span>;

/** Arc of one launch sector on the rose's rim, `index` 0 (N) to 7 clockwise. */
function sectorPath(index: number): string {
  const radius = 29, from = (index * 45 - 22.5 - 90) * Math.PI / 180, to = (index * 45 + 22.5 - 90) * Math.PI / 180;
  const at = (angle: number) => `${(32 + radius * Math.cos(angle)).toFixed(1)} ${(32 + radius * Math.sin(angle)).toFixed(1)}`;
  return `M${at(from)} A${radius} ${radius} 0 0 1 ${at(to)}`;
}

/** The rose in words: the ground wind and gust, any lee wind aloft, then the launch's sectors and where they come from. */
export function roseLabel(values: PointCardValues | null, units: UnitSystem, sectors?: number, sectorsEstimated = false): string {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const point = from === null ? null : compassPoint(from);
  const wind = mps === null ? 'Ground wind unavailable'
    : `Wind ${point ? `from the ${COMPASS_WORDS[point]}, ` : ''}${speed(mps, units)} ${windSpeedUnitLabel(units)}${gust === null ? '' : `, gusts ${gustSpeed(gust, units)}`}`;
  const aloft = values?.aloft, lee = leeSide({ wind: sectors, windEstimated: sectorsEstimated }, aloft);
  const leeText = lee ? `. Lee aloft ${speed(aloft!.mps, units)} ${windSpeedUnitLabel(units)} ${compassPoint(aloft!.fromDeg) ?? ''}` : '';
  return `${wind}${leeText}${sectors ? `. ${formatWind(sectors, sectorsEstimated)}` : ''}`;
}

/**
 * The ground-wind dial: the dial takes the worse of the wind's and the gust's barb colours, and the hazard's once the
 * ground wind, the launch gust or a lee wind aloft puts launches off (the launch mark's own tests); its rim is red on a
 * hazard hour or lee launch. The speed, its unit and the gust sit in the middle, the wedge sits on the rim the
 * wind comes from and a tick marks north. The launch's sectors ring the outside.
 */
function WindRose({ values, units, sectors, sectorsEstimated, hazard }: { values: PointCardValues | null; units: UnitSystem; sectors?: number; sectorsEstimated?: boolean; hazard: boolean }) {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const label = roseLabel(values, units, sectors, sectorsEstimated);
  const lee = leeSide({ wind: sectors, windEstimated: sectorsEstimated }, values?.aloft);
  const off = mps !== null && mps >= STRONG_MPS || values?.launchGustKmh != null && values.launchGustKmh >= GUST_OFF_KMH || lee;
  const face = off ? HAZARD_SWATCH : windSwatch(mps === null || gust === null ? mps : Math.max(mps, gust));
  return (
    <svg class="point-rose" data-lee={lee ? '' : undefined} viewBox="0 0 64 64" width="64" height="64" role="img" aria-label={label} style={face ? { '--swatch-ink': face.ink } : undefined}>
      <defs>
        <pattern id="point-rose-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.5" height="3" fill={LAUNCH_GREEN} /></pattern>
      </defs>
      {sectors ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const level = sectorLevel(sectors, i);
        return level === 2 || level === 1 ? <path key={`s${i}`} d={sectorPath(i)} fill="none" stroke={level === 2 ? LAUNCH_GREEN : 'url(#point-rose-hatch)'} stroke-width="4.5" /> : null;
      }) : null}
      <circle cx="32" cy="32" r="23.5" class="rose-ring" data-hazard={hazard || lee ? '' : undefined} style={face ? { '--swatch-bg': face.bg } : undefined} />
      <circle cx="32" cy="32" r="19" class="rose-face" style={face ? { '--swatch-bg': face.bg } : undefined} />
      <path class="rose-north" d="M32 8.5v4" stroke-width="1.6" />
      {from === null ? null : <path class="rose-wedge" transform={`rotate(${from.toFixed(1)} 32 32)`} d="M32 15L28.2 8.8H35.8Z" stroke-width="0.8" />}
      <text x="32" y={gust === null ? 34 : 30.5} class="rose-num" font-size="14">{speed(mps, units)}</text>
      {mps === null ? null : <text x="32" y={gust === null ? 42 : 37.5} class="rose-num" font-size="7" opacity="0.75">{windSpeedUnitLabel(units)}</text>}
      {gust === null ? null : <text x="32" y="48" class="rose-num" font-size="11">G{gustSpeed(gust, units)}</text>}
      {lee ? <text x="32" y="62" class="rose-num rose-lee" font-size="8" style={{ '--swatch-ink': HAZARD_SWATCH.bg }}>LEE</text> : null}
    </svg>
  );
}

/** Shared star toggle for the point card and Windgram heads. A pack status draws the download on the card's star. */
export function SaveStar({ saved, className = '', id, onToggle, pack, onRetry }: { readonly saved: boolean; readonly className?: string; readonly id?: string; readonly onToggle: () => void; readonly pack?: PackState | null; readonly onRetry?: () => void }) {
  const status = saved ? pack?.status : undefined, retry = status === 'stopped';
  const label = !saved ? 'Save place' : status === 'active' ? `Saved, downloading ${pack!.percent ?? 0}%`
    : status === 'waiting' ? 'Saved, waiting to download' : status === 'whole' ? 'Saved offline'
    : retry ? 'Retry download' : 'Remove saved place';
  return (
    <button type="button" id={id} class={`point-close point-save point-star${className ? ` ${className}` : ''}`} data-status={status}
      aria-pressed={retry ? undefined : saved ? 'true' : 'false'} aria-label={label} title={label} onClick={retry ? onRetry : onToggle}>
      <Glyph id={saved ? 'star' : 'star-outline'} width={status ? 13 : 15} height={status ? 13 : 15} />
      {status === 'active' ? <span class="point-star-pct">{`${pack!.percent ?? 0}%`}</span>
        : status ? <Glyph id={status === 'whole' ? 'check' : status === 'waiting' ? 'busy' : 'retry'} class="point-star-mark" width={11} height={11} /> : null}
    </button>
  );
}

/** Editable place name for a pilot-saved point; tapping switches to an inline input. */
export function PlaceName({ name, open, onRename }: { readonly name: string; readonly open: boolean; readonly onRename: (name: string) => void }) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(name);
  const input = useRef<HTMLInputElement>(null);
  const done = useRef(false);

  const prev = useRef({ name, open });

  useEffect(() => {
    if (prev.current.name !== name || prev.current.open !== open) {
      prev.current = { name, open };
      setEditing(false);
    }
  }, [name, open]);

  useLayoutEffect(() => {
    if (!editing) return;
    input.current?.focus();
    input.current?.select();
  }, [editing]);

  const commit = () => {
    if (done.current) return;
    done.current = true;
    setEditing(false);
    onRename(draft);
  };

  if (editing) {
    return (
      <input
        ref={input}
        type="text"
        class="point-place-input"
        aria-label="Place name"
        maxLength={60}
        value={draft}
        onInput={event => setDraft((event.currentTarget as HTMLInputElement).value)}
        onBlur={commit}
        onKeyDown={event => {
          if (event.isComposing) return;
          if (event.key === 'Enter') { event.preventDefault(); event.stopPropagation(); commit(); }
          else if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); done.current = true; setEditing(false); }
        }}
      />
    );
  }

  return (
    <button type="button" class="point-place-edit" title={name} aria-label={`Rename ${name}`} onClick={() => { done.current = false; setDraft(name); setEditing(true); }}>
      <span class="point-summary-place">{name}</span>
    </button>
  );
}

/** The card for the store's point while its Windgram is closed: place, height and hour; the ground-wind dial, lift, climb and the hour's verdict; the Windgram, Sounding and Meteogram actions; the day strip. */
export function PointCard({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const point = store.view.point.value, forecast = store.view.forecast.value, intent = store.view.intent.value;
  const open = point.open && !point.expanded, place = point.site ? point.location : '', saved = point.saved ?? false;
  const canRename = Boolean(point.site?.own), launchM = point.site?.altitude, launchPending = point.site?.altitudePending;
  const validMs = point.validMs ?? null, values = point.card ?? null, failed = point.failed ?? false;
  const { units, reference, theme } = intent, { timeZone } = forecast;
  const actionsOff = forecast.expired ? 'This run has expired' : forecast.pendingModel !== null ? 'Loading the model' : null;
  const pack = saved && point.site ? packStates.value.get(launchPack(point.site)) ?? null : null;
  const hours = useMemo(() => mapHours(point.hours ?? [], forecast.build), [point.hours, forecast.build]);
  const clearance = launchM !== undefined && values?.liftMslM != null ? values.liftMslM - launchM : null;
  const agl = reference === 'agl', fromLaunch = agl && (launchM !== undefined || launchPending);
  const lift = !agl ? values?.liftMslM ?? null : launchPending ? null : launchM !== undefined ? clearance : values?.liftAglM ?? null;
  /** A height over the launch in words, for titles and labels. */
  const over = (m: number) => `${formatAltitude(Math.abs(m), units)} ${m < 0 ? 'below' : 'above'} launch`;
  const dryMsl = values?.dryTopMslM, dryTop = !agl ? dryMsl !== undefined && `${formatAltitude(dryMsl, units)} MSL`
    : launchM !== undefined && dryMsl !== undefined ? over(dryMsl - launchM) : !launchPending && values?.dryTopAglM !== undefined && `${formatAltitude(values.dryTopAglM, units)} AGL`;
  // The Windgram draws the dry top; here it is the cloud's title.
  const base = dryTop && !values?.noLift ? `Cloud base, dry top ${dryTop}` : 'Cloud base';
  // In MSL the ceiling's height over the launch is its colour and its title.
  const overLaunch = agl || clearance === null ? null : over(clearance);
  const elevation = launchM ?? point.elevationM ?? null;
  const stars = values?.stars, ringHazard = !!stars && (stars.status === 'hazard' || stars.hazards.length > 0);
  // Rebuilt with each render, so the links follow the hour, model and wind height.
  const links = open ? commands.pointElsewhere() : null;
  // A long press on an icon action names it; the click after it is dropped.
  const press = useRef<{ id: PointActionId; timer: ReturnType<typeof setTimeout>; shown: boolean } | null>(null);
  const actionButton = (action: (typeof POINT_ACTIONS)[number]) => {
    const tip = actionsOff ? (action.icon ? `${action.label}: ${actionsOff}` : actionsOff) : action.hint;
    return (
      <button key={action.id} type="button" class="point-action" data-point-action={action.id}
        aria-label={action.icon ? tip : undefined}
        aria-disabled={actionsOff ? 'true' : undefined} title={tip}
        data-dismiss={action.icon ? undefined : ''}
        onPointerDown={event => {
          if (press.current) clearTimeout(press.current.timer);
          press.current = null;
          if (!action.icon || event.pointerType !== 'touch') return;
          const held = { id: action.id, shown: false, timer: setTimeout(() => { held.shown = true; commands.hint(action.label); }, PRESS_MS) };
          press.current = held;
        }}
        onContextMenu={action.icon ? event => event.preventDefault() : undefined}
        onPointerUp={() => { if (press.current) clearTimeout(press.current.timer); }}
        onPointerCancel={() => { if (press.current) clearTimeout(press.current.timer); press.current = null; }}
        onClick={() => {
          const held = press.current; press.current = null;
          if (!(held?.shown && held.id === action.id) && !actionsOff) commands.pointAction(action.id);
        }}>
        <Glyph id={action.glyph} width={13} height={13} />{action.icon ? null : action.label}
      </button>
    );
  };
  return (
    <section id="point-summary" class="point-summary" aria-label={`Point forecast${place ? `, ${place}` : ''}`} hidden={!open} tabIndex={-1}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !actionsOff) { event.preventDefault(); commands.pointAction('windgram'); } }}>
      <span class="point-summary-tail" aria-hidden="true" />
      <header class="point-summary-head">
        {place && !canRename ? <Glyph id="launch" class="point-launch" width={16} height={16} /> : null}
        {place ? (
          canRename ? <PlaceName name={place} open={open} onRename={commands.renameSaved} />
            : <span class="point-summary-place" title={place}>{place}</span>
        ) : null}
        {elevation === null ? null : (
          <span class="point-summary-elev" data-lead={place ? undefined : ''}>{formatAltitude(elevation, units)} <span class="point-ref">MSL</span></span>
        )}
        <span class="point-summary-time">{validMs === null ? null : <><span class="point-muted">{cardWeekday(validMs, timeZone)}</span> {cardHour(validMs, timeZone)}</>}</span>
        <span class="point-head-tools">
          <SaveStar id="point-save" saved={saved} pack={pack} onToggle={commands.toggleSaved} onRetry={commands.retryPacks} />
          <details class="pop point-more">
            <summary class="point-close" aria-label="More" title="More"><Glyph id="ellipsis" width={16} height={16} /></summary>
            <div class="point-more-body pop-body">
              {POINT_ACTIONS.filter(action => action.inMenu).map(actionButton)}
              <button type="button" id="point-copy" class="point-action" data-dismiss onClick={commands.copyPointCoords}><Glyph id="copy" width={13} height={13} />Copy</button>
              {links ? Object.entries(links).map(([name, href]) => (
                <a key={name} class="point-action" href={href} target="_blank" rel="noopener" data-dismiss><Glyph id="external" width={13} height={13} />{name}</a>
              )) : null}
              {saved && pack?.status === 'stopped' ? (
                <button type="button" id="point-unsave" class="point-action" data-dismiss onClick={commands.toggleSaved}><Glyph id="star-outline" width={13} height={13} />Unsave</button>
              ) : null}
            </div>
          </details>
          <button type="button" id="point-close" class="point-close" aria-label="Close point forecast" onClick={commands.closePoint}>
            <Glyph id="close" width={12} height={12} />
          </button>
        </span>
      </header>
      <div class="point-summary-body">
        <WindRose values={values} units={units} sectors={point.site?.wind} sectorsEstimated={point.site?.windEstimated} hazard={ringHazard} />
        {failed ? (
          <p class="point-summary-failed" role="status">Forecast unavailable</p>
        ) : (
          <div class="point-summary-lines">
            <div class="point-line">
              {values?.cloudBase
                ? <span class="point-line-lead" title={base}><Glyph id="clouds" width={15} height={15} /><span class="sr-only">{base}</span></span>
                : <span class="tol-badge" title="Top of usable lift">▲ TOL</span>}
              {values?.noLift ? <span title="No usable lift">0<span class="sr-only">, no usable lift</span></span>
                : <span data-below-launch={clearance !== null && clearance < 0 ? '' : undefined} title={overLaunch ?? undefined}>{signed(lift, units)} <span class="point-ref">{fromLaunch ? '↑ Launch' : reference.toUpperCase()}</span>{overLaunch ? <span class="sr-only">, {overLaunch}</span> : null}</span>}
            </div>
            <div class="point-line">
              <span class="point-line-lead" title="Climb"><Glyph id="climb" width={15} height={15} /><span class="sr-only">Climb</span></span>
              <Pill text={formatClimbRate(values?.climbMps ?? null, units).replace('—', '–')} swatch={climbSwatch(values?.climbMps ?? null)} />
            </div>
            {/* The hour's text names the stars or hazard, what limits them and the flags, also for a 0★ hour that draws nothing. */}
            <div class="point-line point-verdict" onClick={() => { if (stars?.text) commands.hint(stars.text); }}>
              <Verdict stars={stars} />
              {point.airspace && !launchPending ? <AirspaceBox airspace={point.airspace} theme={theme} onOpen={actionsOff ? null : () => commands.pointAction('windgram')} /> : null}
            </div>
          </div>
        )}
        <div class="point-actions">
          {POINT_ACTIONS.filter(action => !action.inMenu && !action.icon).map(actionButton)}
          <div class="point-action-icons">{POINT_ACTIONS.filter(action => action.icon).map(actionButton)}</div>
        </div>
      </div>
      {validMs === null || failed ? <span class="point-day" aria-hidden="true" /> : (
        <DayStrip hours={hours} validMs={validMs} timeZone={timeZone} theme={theme} onHour={commands.selectFrameId} />
      )}
    </section>
  );
}
