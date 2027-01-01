import { MINUTE_MS } from '@av/contracts/time';
import type { ComponentChildren } from 'preact';
import { useRef } from 'preact/hooks';
import { baseUnitSystem, checkedHour, formatAltitude, formatNumber, LOW_WIND_DEPTH_M, surfaceVisibilityM, timeZoneOffsetMinutesAt, type DisplayUnits, type HazardId, type MissingCheck, type PointCardStars, type PointCardValues, type PointFrame } from '@av/client';
import { compassPoint, displayedGustSpeed, displayedWindSpeed, formatPrecipitation, METRES_PER_FOOT, windSpeedUnitLabel } from '@av/contracts/units';
import type { CardAirspace } from '@av/windgram/airspace';
import { Glyph } from '../../ui/glyphs';
import { TermTip } from '../../ui/term-tip';
import { themeChrome, type MapTheme } from '../../themes/registry';
import { bandSwatches, starFigure, starSwatch } from '../../layers/bands';
import { formatVisibility, REDUCED_VISIBILITY_M } from '../../layers/visibility';
import { formatLateralDist } from '../airspace/airspace-inspector-model';
import { ALOFT_M, GUST_CROSS_KMH, GUST_OFF_KMH, LAUNCH_GREEN, leeSide, ROUGH_MPS, sectorLevel, STRONG_MPS, tailWind } from '../sites/launch-fit';
import { formatWind } from '../sites/site-search';
import { dayStrip, STRIP_HOURS } from './day-strip';
import { cautionItems, hazardItems } from './hazard-items';
import type { PointHour } from './point-session';
import { gustSwatch, HAZARD_SWATCH, type Swatch } from './tier-colours';

// Point hazard detail starts at half a tenth of a mm/h (#650), below the rain symbol threshold.
const PRECIP_CUE_MIN_MM_H = 0.05;

const COMPASS_WORDS: Record<string, string> = { N: 'north', E: 'east', S: 'south', W: 'west' };

/** The card's hour, "15:00", on the site's clock. */
export function cardHour(validMs: number, timeZone: string): string {
  return new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * MINUTE_MS).toISOString().slice(11, 16);
}

const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
export const cardWeekday = (validMs: number, timeZone: string): string => WEEKDAYS[new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * MINUTE_MS).getUTCDay()]!;

const speed = (mps: number | null, units: DisplayUnits): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');
const gustSpeed = (mps: number, units: DisplayUnits): string => String(displayedGustSpeed(mps, units) ?? '–');
const formatHours = (hours: number) => String(Math.round(hours * 10) / 10);
/** Short label for a gust's time support (`1h max`, `3h max`, or `instant`), or null when unknown. */
export function gustWindowLabel(hours: number | null | undefined): string | null {
  if (hours == null || !Number.isFinite(hours) || hours < 0) return null;
  return hours === 0 ? 'instant' : `${formatHours(hours)}h max`;
}

/** Liquid-equivalent precipitation rate with interval length and total amount when known. */
function precipCueText(mmPerHour: number, windowH: number | null | undefined, outlook: boolean | undefined, units: DisplayUnits): string {
  const unit = baseUnitSystem(units) === 'imperial' ? 'in' : 'mm';
  const rate = `Precip ${formatPrecipitation(mmPerHour, units)} ${unit}/h`;
  if (windowH == null || !Number.isFinite(windowH) || windowH < 0) return rate;
  if (windowH === 0) return `${rate} (instant)`;
  return `${rate} (${formatHours(windowH)}h ${windowH > 1 && outlook ? 'outlook ' : ''}mean, ${formatPrecipitation(mmPerHour * windowH, units)} ${unit})`;
}
/** A height that may sit below its reference, with a true minus. */
const signedAltitude = (metres: number | null, units: DisplayUnits): string => formatAltitude(metres, units).replace('—', '–').replace('-', '−');

export const aboveLaunch = (m: number, units: DisplayUnits) =>
  `${formatAltitude(Math.abs(m), units)} ${m < 0 ? 'below' : 'above'} launch`;

// The launch page scrolls above the time dock.
function revealLaunchPanel(panel: Element | null) {
  if (panel?.closest('.launch-page details[open]')) panel.scrollIntoView({ block: 'nearest' });
}

function Terrain({ id, units, launch, ground, model }: {
  id: string; units: DisplayUnits; launch?: number; ground: number; model?: number | null;
}) {
  const base = launch ?? ground;
  const imperial = baseUnitSystem(units) === 'imperial';
  const height = (m: number) => formatNumber(imperial ? m / METRES_PER_FOOT : m).replace('-', '−');
  const row = (label: string, metres: number, icon: 'launch' | 'terrain' | 'step', term?: 'model-ground') => {
    const delta = height(metres - base);
    return <tr>
      <th scope="row"><Glyph id={icon} width={16} height={16} />{term ? <TermTip term={term}>{label}</TermTip> : label}</th>
      <td>{height(metres)}</td>
      <td>{metres > base && delta !== '0' ? '+' : ''}{delta}</td>
    </tr>;
  };
  return (
    <details class="pop ceiling-terrain" onToggle={event => revealLaunchPanel(event.currentTarget.lastElementChild)}>
      <summary class="point-close" aria-label="Terrain" aria-controls={id}><Glyph id="terrain" width={15} height={10} /></summary>
      <div id={id} class="pop-body ceiling-levels" ref={model != null && launch != null ? revealLaunchPanel : undefined}>
        <table>
          <thead><tr><th>Elevation ({imperial ? 'ft' : 'm'})</th><th>MSL</th><th>{launch != null ? 'Δ Launch' : 'Δ Ground'}</th></tr></thead>
          <tbody>
            {launch != null && row('Launch', launch, 'launch')}
            {row('Ground', ground, 'terrain')}
            {model != null && row('Model ground', model, 'step', 'model-ground')}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The model's ground stands in for the point's (or with `forecast`, the shown ground is not the valid `siteTerrain` the forecast's AGL heights stand on). */
export const modelGround = (
  point: { readonly site?: { readonly altitude?: number } | null; readonly elevationM?: number | null; readonly elevationModel?: boolean; readonly series?: { readonly siteTerrain?: { readonly status: string; readonly elevationM: number | null } | null } | null },
  forecast?: boolean
): boolean => point.site?.altitude === undefined && (!!point.elevationModel || (!!forecast && !!point.series && (point.series.siteTerrain?.status !== 'valid' || point.series.siteTerrain.elevationM !== point.elevationM)));

export function Ceiling({ id, values, units, reference, launch, ground, approx, select }: {
  id: string;
  values?: PointCardValues | null;
  units: DisplayUnits;
  reference: 'agl' | 'msl';
  launch?: number;
  ground?: number | null;
  /** The ground is the model's (`PointView.elevationModel`): heights over it are not offered. */
  approx?: boolean;
  select: ((reference: 'agl' | 'msl') => void) | null;
}) {
  const msl = approx || reference === 'msl';
  const clearance = launch != null && values?.liftMslM != null ? values.liftMslM - launch : null;
  const below = clearance !== null && clearance < 0;
  const fromLaunch = launch != null;
  const height = msl ? values?.liftMslM : fromLaunch ? clearance : values?.liftAglM;
  const over = msl && clearance !== null ? aboveLaunch(clearance, units) : undefined;
  const model = values?.modelGroundM;
  const mismatch = ground != null && ((model != null && Math.abs(ground - model) >= 5) || (launch != null && Math.abs(launch - ground) >= 5));
  const reading = () => <span data-below-launch={below ? '' : undefined} title={over}>{signedAltitude(height ?? null, units)} <span class="point-ref">{below ? '↓ ' : ''}{msl ? 'MSL' : fromLaunch ? clearance !== null && clearance > 0 ? '↑ Launch' : 'Launch' : 'AGL'}</span>{over ? <span class="sr-only">, {over}</span> : null}</span>;
  return <>
    {values?.noLift ? <span title="No usable lift">0<span class="sr-only">, no usable lift</span></span> :
      approx ? <span>{signedAltitude(height ?? null, units)} <span class="point-ref">MSL</span></span> :
      select === null ? reading() : <button type="button" class="ceiling-button" title={msl ? fromLaunch ? 'Launch' : 'AGL' : 'MSL'} onClick={() => select(msl ? 'agl' : 'msl')}>
        {reading()}
      </button>}
    {mismatch && <Terrain id={id} units={units} launch={launch} ground={ground} model={model} />}
  </>;
}

const NO_STORM_DATA = 'No storm data', STORM_RISK = 'Storm risk', ROUGH_ALOFT = 'Rough aloft', LOW_CLOUD = 'Low cloud';
const MISSING_LABEL: Partial<Record<MissingCheck, string>> = { gust: 'gusts', cape: 'CAPE', reason: 'rating reason' };

/** Detailed tap readout for the point card's verdict line and hazard badge. */
export function hazardCue(stars: PointCardStars, values: PointCardValues | null, units: DisplayUnits = 'metric', rough = false, visibility?: string | null) {
  const details: string[] = [], unit = windSpeedUnitLabel(units);
  const flagged = (id: HazardId) => stars.hazards.some(h => h.id === id) || (stars.cautions as readonly string[] | undefined)?.includes(id) === true;
  const has = (id: HazardId) => stars.limit === id || flagged(id);
  const wind = (mps: number, deg: number | null | undefined) => `${speed(mps, units)} ${unit}${deg != null ? ` ${compassPoint(deg)}` : ''}`;
  const addBandWind = (id: 'wind-low' | 'wind-aloft', reading: PointCardValues['lowBandWind']) => {
    if (!has(id)) return;
    if (!reading) {
      details.push(`Wind ${id === 'wind-low' ? '0–' : '≥'}${formatAltitude(LOW_WIND_DEPTH_M, units)} AGL`);
      return;
    }
    const level = reading.aglM === 10 ? '10 m' : `${formatAltitude(reading.aglM, units)} AGL`;
    details.push(`${level} ${wind(reading.mps, reading.fromDeg)}`);
  };
  addBandWind('wind-low', values?.lowBandWind);
  const crest = values?.aloft;
  if (rough && crest && !flagged('wind-aloft')) {
    details.push(`${ROUGH_ALOFT} · ${formatAltitude(ALOFT_M, units)} AGL ${wind(crest.mps, crest.fromDeg)}`);
  } else {
    addBandWind('wind-aloft', values?.aloftBandWind);
  }
  if (has('gusts') && values?.gustMps != null) {
    const w = values.gustWindowH;
    details.push(`Gusts ${gustSpeed(values.gustMps, units)} ${unit}${w == null ? '' : w === 0 ? ' (instant)' : ` (${+w.toFixed(1)} h max)`}`);
  }
  const mm = stars.rain.state === 'value' ? stars.rain.mmPerHour : 0;
  if (mm >= PRECIP_CUE_MIN_MM_H && (has('rain') || has('showers') || stars.advisories.includes('wet'))) {
    details.push(precipCueText(mm, values?.precipWindowH, values?.precipOutlook, units));
  }
  if (stars.lowCloud && !/\blow cloud\b/i.test(stars.text)) details.push(LOW_CLOUD);
  if (stars.missing.length) details.push(`Missing: ${stars.missing.map(c => MISSING_LABEL[c] ?? c.replace('-', ' ')).join(', ')}`);
  if (visibility) details.push(visibility);
  return { lead: stars.text, details, text: [stars.text, ...details].join(' · ') };
}

/** The verdict line's glyphs: the hour's hazards, sub-hazard wind/gust cautions, low cloud, a storm-risk cap, and a warning where storm data is missing by day. */
export function verdictItems(stars: PointCardStars) {
  const items = hazardItems(stars);
  if (stars.cautions?.length) {
    for (const item of cautionItems(stars)) if (!items.some(existing => existing.glyph === item.glyph)) items.push(item);
  }
  if (stars.lowCloud) items.push({ glyph: 'clouds', word: LOW_CLOUD });
  if (stars.advisories.includes('storm-risk') && !items.some(item => item.glyph === 'storm')) items.push({ glyph: 'storm', word: STORM_RISK });
  if (stars.missing.includes('storm') && stars.factor !== 'night'
    && !items.some(item => item.glyph === 'storm' || item.glyph === 'warn')) items.push({ glyph: 'warn', word: NO_STORM_DATA });
  return items;
}

/** The hour's verdict line: its stars, or its hazard, and the weather flags as glyphs. */
export function Verdict({ stars, visibility, rough, inlineEdge, cue, cueOpen, onToggleCue }: { stars: PointCardStars | null | undefined; visibility?: string | null; rough?: boolean; inlineEdge?: boolean; cue?: string | null; cueOpen?: boolean; onToggleCue?: () => void }) {
  if (!stars) return null;
  const hazard = stars.status === 'hazard', hasHazard = hazard || stars.hazards.length > 0, items = verdictItems(stars);
  const stormOnly = stars.windChecks === 'read' && stars.hazardInputs === 'read' && stars.missing.length === 1 &&
    items.some(item => item.word === NO_STORM_DATA);
  const incomplete = (inlineEdge && stars.boundaryIncomplete) || (checkedHour(stars) === 'unknown' && !stormOnly);
  const aloft = rough && !items.some(item => item.glyph === 'wind-aloft');
  const words = [...items.map(item => item.word), aloft && ROUGH_ALOFT, incomplete && 'Incomplete checks', visibility].filter(Boolean).join(' · ');
  const glyphs = <>
    {items.map(item => <Glyph key={item.glyph} id={item.glyph} width={14} height={14} stroke-width="2.2" />)}
    {aloft && <><Glyph id="wind-aloft" width={14} height={14} />{!onToggleCue && <span class="point-rough">{ROUGH_ALOFT}</span>}</>}
    {incomplete && <b class="point-incomplete">?</b>}
    {visibility && <Glyph id="visibility" width={14} height={14} stroke-width="2.2" />}
  </>;
  const visibilityOnly = visibility && !items.length && !aloft;
  const pureCaution = !hasHazard && Boolean(stars.cautions?.length || stars.lowCloud || visibilityOnly);
  const badgeLabel = words ? (pureCaution && stars.stars === 0 ? `Caution: ${words}` : words) : '';
  const badgeAttrs = { class: 'point-hazard', 'data-hazard': hazard ? '' : undefined, 'data-caution': pureCaution ? '' : undefined };
  return (
    <>
      {!hazard && stars.stars !== null && stars.stars >= 0.5 ? <span class="point-stars" role="img" aria-label={stars.text} title={stars.text}>{starFigure(stars.stars)}★</span> : null}
      {words ? cue ? (
        <details class="pop" onToggle={event => revealLaunchPanel(event.currentTarget.lastElementChild)}>
          <summary {...badgeAttrs} aria-label={badgeLabel}>{glyphs}</summary>
          <div class="point-cue pop-body" role="region" aria-label={hasHazard ? 'Hazard' : 'Caution'}>{cue}</div>
        </details>
      ) : onToggleCue ? (
        <button type="button" {...badgeAttrs} data-vis={visibilityOnly && !incomplete ? '' : undefined} aria-label={badgeLabel} title={badgeLabel}
          aria-expanded={cueOpen ? 'true' : 'false'} aria-controls={cueOpen ? 'point-cue' : undefined}
          onClick={event => { event.stopPropagation(); onToggleCue(); }}>{glyphs}</button>
      ) : <span {...badgeAttrs} role="img" aria-label={badgeLabel} title={badgeLabel}>{glyphs}</span> : null}
    </>
  );
}

export function ShearBadge() {
  return (
    <TermTip term="sheared" class="point-sheared" ariaLabel="Sheared lift">
      <Glyph id="shear" width={16} height={16} />
    </TermTip>
  );
}

/** Terse grid-edge cue shown when the 15 km hazard neighbourhood clipped a grid boundary or missing donor. */
export function EdgeBadge({ compact = false }: { compact?: boolean }) {
  return (
    <TermTip term="grid-edge" class="point-edge" ariaLabel="Grid edge · < 15 km">
      <Glyph id="grid-edge" width={12} height={12} />{!compact && 'Edge'}
    </TermTip>
  );
}

function airspaceButton(cls: string, title: string, label: string, swatch: string, onOpen: (() => void) | null, content: ComponentChildren) {
  const shared = { class: cls, title, 'aria-label': label, style: { '--swatch-bg': swatch } };
  if (!onOpen) return <span {...shared} role="img" aria-disabled="true" onClick={event => event.stopPropagation()}>{content}</span>;
  return <button type="button" {...shared} onClick={event => { event.stopPropagation(); onOpen(); }}>{content}</button>;
}

/** The airspace over the point, as a VFR chart prints it. */
export function AirspaceBox({ airspace, theme, onOpen }: { airspace: CardAirspace; theme: MapTheme; onOpen: (() => void) | null }) {
  const { kind, cls, inside, top, bottom, tags } = airspace, { airspaceControl, airspaceNoGo, airspaceCaution } = themeChrome(theme).basemap;
  const limit = airspace.unknown ? (
    <span class="point-airspace-badge">?</span>
  ) : kind === 'radio' ? null : (
    <>
      <span class="point-airspace-badge" data-inside={inside ? '' : undefined} data-kind={kind}>
        {kind === 'ctl' ? cls : kind === 'danger' ? <Glyph id="warn" width={11} height={11} /> : <Glyph id="no-go" width={11} height={11} stroke-width="2.4" />}
      </span>
      <span class="point-airspace-box"><span>{top}</span><span>{bottom}</span></span>
      {tags.length > 1 ? <span class="point-airspace-more">+{tags.length - 1}</span> : null}
    </>
  );
  const equipment = airspace.equipment ?? [];
  const content = <>{limit}{equipment.length > 0 && (
    <span class="point-equipment">{[...new Set(equipment.map(item => item.code))].map(code => <span key={code}>{code}</span>)}</span>
  )}</>;
  const names = [...tags, ...equipment.map(item => item.tag)];
  const title = airspace.unknown ? "Airspace didn't load" : names.join('\n');
  const label = airspace.unknown ? title : `${kind === 'danger' ? 'Caution airspace' : 'Airspace'} ${top ? `${top} over ${bottom}: ` : ''}${names.join(', ')}`;
  const swatch = airspace.unknown ? 'var(--av-text-muted)' : kind === 'nogo' ? airspaceNoGo : kind === 'danger' ? airspaceCaution : airspaceControl;
  return airspaceButton('point-airspace', title, label, swatch, onOpen, content);
}

/** Muted hollow nearby-airspace badge shown when no airspace is directly overhead and a `ctl`/`nogo`/`danger` zone lies within 5 km, or a neighbouring tile failed (`unknown`). */
export function AirspaceNearbyBadge({ units, unknown = false, onOpen }: { units: DisplayUnits; unknown?: boolean; onOpen: (() => void) | null }) {
  const dist = formatLateralDist(5000, units);
  const label = unknown ? `Airspace within ${dist} didn't load` : `Airspace within ${dist}`;
  return airspaceButton('point-airspace point-airspace-nearby', label, label, 'var(--av-text-muted)', onOpen, <span class="point-airspace-badge">&lt;{dist}{unknown ? ' ?' : ''}</span>);
}

/** The selected hour's local day, 06 to 21: a cell per hour in the map's star colours. */
export function DayStrip({ hours, validMs, timeZone, theme, onHour }: { hours: readonly PointHour[]; validMs: number; timeZone: string; theme: MapTheme; onHour: (id: string, history: 'push' | 'replace', release?: AbortSignal) => void }) {
  const strip = dayStrip(hours, validMs, timeZone), swatches = bandSwatches(theme), { colors } = swatches;
  const drag = useRef<{ pointer: number; end: AbortController }>();
  const finish = (event: PointerEvent) => {
    if (drag.current?.pointer !== event.pointerId) return;
    drag.current.end.abort();
    drag.current = undefined;
  };
  const pick = (event: PointerEvent, history: 'push' | 'replace') => {
    const box = (event.currentTarget as HTMLElement).getBoundingClientRect();
    const id = strip.picks[Math.min(STRIP_HOURS - 1, Math.max(0, Math.floor((event.clientX - box.left) / box.width * STRIP_HOURS)))];
    if (id) onHour(id, history, drag.current?.end.signal);
  };
  const step = (event: KeyboardEvent) => {
    if (event.key === 'Home' || event.key === 'End') {
      const id = event.key === 'Home' ? strip.selectable[0] : strip.selectable.at(-1);
      if (id) { event.preventDefault(); event.stopPropagation(); onHour(id, 'replace'); }
      return;
    }
    const by = event.key === 'ArrowRight' ? 1 : event.key === 'ArrowLeft' ? -1 : 0;
    for (let i = strip.from + by; by && i >= 0 && i < STRIP_HOURS; i += by) {
      const id = strip.cells[i]?.id;
      if (id) { event.preventDefault(); event.stopPropagation(); onHour(id, 'replace'); return; }
    }
  };
  const fill = (stars: PointHour['stars']) => starSwatch(stars, swatches);
  const at = (cell: number) => `${cell / STRIP_HOURS * 100}%`;
  return (
    <div class="point-day" role="slider" tabIndex={0} aria-label="Hour" aria-valuemin={0} aria-valuemax={Math.max(0, strip.selectable.length - 1)}
      aria-valuenow={strip.sliderValue} aria-valuetext={cardHour(validMs, timeZone)}
      onPointerDown={event => {
        if (drag.current) return;
        event.currentTarget.setPointerCapture(event.pointerId);
        drag.current = { pointer: event.pointerId, end: new AbortController() };
        pick(event, 'push');
      }}
      onPointerMove={event => { if (drag.current?.pointer === event.pointerId && event.currentTarget.hasPointerCapture(event.pointerId)) pick(event, 'replace'); }}
      onPointerUp={finish} onPointerCancel={finish} onLostPointerCapture={finish}
      onKeyDown={step}>
      {strip.windows.map(([first, last]) => <span key={first} class="point-day-window" style={{ '--at': at(first), '--span': at(last - first + 1), '--swatch-bg': colors[3] }} />)}
      <span class="point-day-cells">
        {strip.cells.map((cell, i) => <span key={i} class="point-day-cell" data-selected={i === strip.selected ? '' : undefined} style={{ '--swatch-bg': fill(cell.stars) }} />)}
      </span>
      <span class="point-day-hours" aria-hidden="true">
        {strip.ticks.map(tick => <span key={tick.at} style={{ '--at': at(tick.at) }}>{tick.label}</span>)}
      </span>
    </div>
  );
}

/** A value on the Windgram's colour for it. */
export const TierPill = ({ text, swatch }: { text: string; swatch: Swatch | null }) =>
  <span class="tier-pill" style={swatch ? { '--swatch-bg': swatch.bg, '--swatch-ink': swatch.ink } : undefined}>{text}</span>;

function sectorPath(index: number): string {
  const radius = 29, from = (index * 45 - 22.5 - 90) * Math.PI / 180, to = (index * 45 + 22.5 - 90) * Math.PI / 180;
  const at = (angle: number) => `${(32 + radius * Math.cos(angle)).toFixed(1)} ${(32 + radius * Math.sin(angle)).toFixed(1)}`;
  return `M${at(from)} A${radius} ${radius} 0 0 1 ${at(to)}`;
}

const effectiveGust = (values: PointCardValues | null) =>
  values?.gustMps == null ? null : values.windMps == null ? values.gustMps : Math.max(values.gustMps, values.windMps);

/** Ground wind, gust, tailwind, lee or rough air aloft, and launch sectors. */
export function roseLabel(values: PointCardValues | null, units: DisplayUnits, sectors?: number, sectorsEstimated = false, sectorsUnknown = false): string {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = effectiveGust(values);
  const gustWindow = gust === null ? null : gustWindowLabel(values?.gustWindowH);
  const point = from === null ? null : compassPoint(from);
  const wind = mps === null ? 'Ground wind unavailable'
    : `Wind ${point ? `from the ${[...point].map(c => COMPASS_WORDS[c]).join('-')}, ` : ''}${speed(mps, units)} ${windSpeedUnitLabel(units)}${gust === null ? '' : `, gusts ${gustSpeed(gust, units)}${gustWindow ? ` (${gustWindow})` : ''}`}`;
  const site = { wind: sectors, windEstimated: sectorsEstimated }, aloft = values?.aloft;
  const tail = from !== null && mps !== null && tailWind(site, { mps, fromDeg: from });
  const high = leeSide(site, aloft) ? 'Lee' : aloft && aloft.mps >= ROUGH_MPS ? 'Rough' : '';
  const above = high && aloft ? `. ${high} aloft ${speed(aloft.mps, units)} ${windSpeedUnitLabel(units)} ${compassPoint(aloft.fromDeg) ?? ''}` : '';
  return `${wind}${tail ? '. Tailwind' : ''}${above}${sectors ? `. ${formatWind(sectors, sectorsEstimated)}` : sectorsUnknown ? '. Launch directions unknown' : ''}`;
}

/** Shared WindRose and verdict presentation for an assessed hour across PointCard, LaunchPage and Snowglobe. */
export function assessedHourPresentation(options: {
  readonly values: PointCardValues | null;
  readonly units: DisplayUnits;
  readonly sectors?: number;
  readonly sectorsEstimated?: boolean;
  readonly sectorsUnknown?: boolean;
  readonly visibility?: PointFrame['layers']['visibility'];
  readonly suppressAssessment?: boolean;
}) {
  const { values, units, sectors, sectorsEstimated = false, sectorsUnknown = false, visibility: visCell, suppressAssessment = false } = options;
  const stars = suppressAssessment ? null : values?.stars ?? null;
  const status = stars?.status ?? null;
  const site = { wind: sectors, windEstimated: sectorsEstimated };
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null;
  const lee = leeSide(site, values?.aloft);
  const tail = from !== null && mps !== null && tailWind(site, { mps, fromDeg: from });
  const off = mps !== null && mps >= STRONG_MPS || values?.launchGustKmh != null && values.launchGustKmh >= GUST_OFF_KMH || lee || tail;
  const hazard = Boolean(stars && (stars.status === 'hazard' || stars.hazards.length > 0)) || lee;
  const ariaLabel = roseLabel(values, units, sectors, sectorsEstimated, sectorsUnknown);
  const rough = !lee && (values?.aloft?.mps ?? 0) >= ROUGH_MPS;
  const visM = suppressAssessment ? null : surfaceVisibilityM(visCell);
  const visibility = visM !== null && visM < REDUCED_VISIBILITY_M
    ? `Surface visibility ${formatVisibility(visM, units).text}` : null;
  return { stars, status, hazard, ariaLabel, rough, lee, off, tail, visibility } as const;
}

/** The ground-wind dial with launch good/possible sectors around the rim. */
export function WindRose({ values, units, sectors, sectorsEstimated, sectorsUnknown, hazard, ariaLabel, showSurface, expanded, loading, onToggle, idPrefix = 'point' }: {
  values: PointCardValues | null;
  units: DisplayUnits;
  sectors?: number;
  sectorsEstimated?: boolean;
  sectorsUnknown?: boolean;
  hazard: boolean;
  ariaLabel?: string;
  showSurface?: boolean;
  expanded?: boolean;
  loading?: boolean;
  onToggle?: (() => void) | null;
  idPrefix?: string;
}) {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = effectiveGust(values);
  const gustWindow = gust === null ? null : gustWindowLabel(values?.gustWindowH);
  const unknownSectors = Boolean(sectorsUnknown && !sectors);
  const { off, lee, ariaLabel: defaultLabel } = assessedHourPresentation({ values, units, sectors, sectorsEstimated, sectorsUnknown: unknownSectors });
  const label = (showSurface ? 'SFC (surface) · ' : '') + (ariaLabel ?? defaultLabel);
  const face = off ? HAZARD_SWATCH : gustSwatch(mps === null ? null : gust ?? mps, values?.launchGustKmh, GUST_CROSS_KMH);
  const interactive = Boolean(onToggle);
  const hatchId = `${idPrefix}-rose-hatch`;
  const svg = (
    <svg class="point-rose" data-lee={lee ? '' : undefined} data-sectors-unknown={unknownSectors ? '' : undefined} viewBox="0 0 64 64" width="58" height="58"
      role={interactive ? undefined : 'img'} aria-label={interactive ? undefined : label} aria-hidden={interactive ? 'true' : undefined}
      style={face ? { '--swatch-ink': face.ink } : undefined}>
      <defs>
        <pattern id={hatchId} width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.5" height="3" fill={LAUNCH_GREEN} /></pattern>
      </defs>
      {sectors ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const level = sectorLevel(sectors, i);
        return level === 2 || level === 1 ? <path key={`s${i}`} d={sectorPath(i)} fill="none" stroke={level === 2 ? LAUNCH_GREEN : `url(#${hatchId})`} stroke-width="4.5" /> : null;
      }) : null}
      <circle cx="32" cy="32" r="23.5" class="rose-ring" data-hazard={hazard || lee ? '' : undefined} style={face ? { '--swatch-bg': face.bg } : undefined} />
      <circle cx="32" cy="32" r="19" class="rose-face" style={face ? { '--swatch-bg': face.bg } : undefined} />
      <path class="rose-north" d="M32 8.5v4" stroke-width="1.6" />
      {from === null ? null : <path class="rose-wedge" transform={`rotate(${from.toFixed(1)} 32 32)`} d="M32 15L28.2 8.8H35.8Z" stroke-width="0.8" />}
      {showSurface && <text x="4" y="5" text-anchor="middle" font-size="10" font-weight="800" fill="currentColor">SFC</text>}
      <text x="32" y={gust === null ? 34 : 30.5} class="rose-num" font-size="14">{speed(mps, units)}</text>
      {mps === null ? null : <text x="32" y={gust === null ? 42 : 37.5} class="rose-num" font-size="7">{windSpeedUnitLabel(units)}</text>}
      {gust === null ? null : <text x="32" y="48" class="rose-num" font-size="11">G{gustSpeed(gust, units)}</text>}
      {(lee || gustWindow) && <text x="32" y={lee || sectors && sectorLevel(sectors, 4) ? 70 : 62}
        class={lee ? 'rose-num rose-lee' : 'rose-num rose-gust-window'} font-size={lee ? 8 : 7.5}>{lee ? 'LEE' : gustWindow}</text>}
      {unknownSectors && <>
        <circle cx="32" cy="32" r="29" class="rose-unknown-rim" />
        <circle cx="55" cy="9" r="7.5" class="rose-unknown-badge" />
        <text x="55" y="12.5" class="rose-num rose-unknown" font-size="10">?</text>
      </>}
    </svg>
  );
  if (!onToggle) return svg;
  return (
    <button
      type="button"
      id="point-rose" class="point-rose-btn"
      aria-expanded={expanded ? 'true' : 'false'}
      aria-busy={loading || undefined}
      aria-controls={expanded ? 'point-wind-ribbon' : undefined}
      aria-label={`${label}. Day wind`}
      title={expanded ? 'Hide day wind' : 'Show day wind'}
      onClick={event => { event.stopPropagation(); onToggle(); }}
    >
      {svg}
      <span class="point-rose-pip" aria-hidden="true"><Glyph id="wind" width={10} height={10} /></span>
    </button>
  );
}
