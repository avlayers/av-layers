import { formatAltitude, formatClimbRate, timeZoneOffsetMinutesAt, STAR_FLAG_STORM, STAR_FLAG_WET, STAR_WHY, type PointCardStars, type PointCardValues, type StarFactor, type UnitSystem } from '@av/client';
import { compassPoint, displayedWindSpeed, gustStandsOut, KNOTS_PER_MPS, windSpeedUnitLabel } from '@av/contracts/units';
import type { PreviewCommands } from '../../app/preview-commands';
import type { PreviewStore } from '../../stores/app-store';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import type { AltitudeReference } from '../../layers/registry';
import { POINT_ACTIONS, type PointActionId } from './point-actions';
import { climbSwatch, windSwatch, type Swatch } from './tier-colours';
import { LAUNCH_GREEN, sectorLevel } from '../sites/launch-fit';
import { formatWind } from '../sites/site-search';

interface PointCardProps {
  readonly open: boolean;
  /** Launch name, or empty for a point that is no launch. */
  readonly place: string;
  /** The launch's wind sectors (`Site.wind`), and whether they come from terrain (`Site.windEstimated`). */
  readonly sectors?: number;
  readonly sectorsEstimated?: boolean;
  readonly elevationM: number | null;
  readonly hour: string;
  readonly values: PointCardValues | null;
  /** The series failed before any value arrived. */
  readonly failed: boolean;
  readonly units: UnitSystem;
  readonly reference: AltitudeReference;
  /** Why the actions are off, or null when they work. */
  readonly actionsOff: string | null;
  readonly onClose: () => void;
  readonly onAction: (id: PointActionId) => void;
  /** Copies the point's coordinates. */
  readonly onCopy: () => void;
  /** The map draws Stars: the header shows the hour's rating and what limits it. */
  readonly starsShown?: boolean;
}

const STORM_NEARBY = 'Storm nearby';
/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance: the card, the route planner, the readout and the reticle. */
export const HAZARD_GLYPH: Partial<Record<StarFactor, GlyphId>> = {
  storm: 'storm', storms: 'storm', 'storm-nearby': 'storm', showers: 'rain', rain: 'rain', gusts: 'gust', 'wind-low': 'wind-low', 'wind-aloft': 'wind-aloft'
};
const STORMY: ReadonlySet<StarFactor> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);

/**
 * A cell's hazard glyphs: its hazard on a `hazard` cell, then a storm nearby and rain from the weather flags when the
 * hazard is not already one; the storm's cloud carries its rain. A rated cell under a coarse hatch shows only its flags.
 */
export function hazardGlyphs(factor: StarFactor | null, flags: number, hazard = true): GlyphId[] {
  const glyphs: GlyphId[] = hazard ? [(factor && HAZARD_GLYPH[factor]) || 'warn'] : [];
  if (flags & STAR_FLAG_STORM && !(factor && STORMY.has(factor))) glyphs.push('storm');
  if (flags & STAR_FLAG_WET && !glyphs.includes('rain') && !glyphs.includes('storm')) glyphs.push('rain');
  return glyphs;
}
/** Star factors that are a hazard to fly in, as the card's short badge. */
export const HAZARD_WORD: Partial<Record<StarFactor, string>> = {
  storm: 'Storm', storms: 'Storm', 'storm-nearby': STORM_NEARBY, showers: 'Showers', rain: 'Rain', gusts: 'Gusts',
  'wind-low': 'Low-level wind', 'wind-aloft': 'Wind aloft', 'hazard-data-missing': 'No storm data'
};
const COMPASS_WORDS: Record<string, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west'
};

/** The card's hour, "15:00", on the map's clock so it reads like the dock. */
export function cardHour(validMs: number, timeZone: string): string {
  return new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * 60_000).toISOString().slice(11, 16);
}

const speed = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');

/**
 * The hour's hazard glyphs (`hazardGlyphs`: the hazard, then a storm nearby and rain from the flags) and their words,
 * or null; `ring` reddens the rose for a hazard or a storm nearby.
 */
export function pointHazard(stars: PointCardStars | null | undefined): { glyphs: GlyphId[]; label: string; ring: boolean } | null {
  if (!stars) return null;
  const hazard = stars.status === 'hazard', glyphs = hazardGlyphs(stars.factor, stars.flags, hazard);
  if (!glyphs.length) return null;
  const words = glyphs.map((glyph, i) => i === 0 && hazard
    ? `${(stars.factor && HAZARD_WORD[stars.factor]) || 'Hazard'}${stars.factor ? `: ${STAR_WHY[stars.factor]}` : ''}`
    : glyph === 'storm' ? STORM_NEARBY : 'Rain');
  return { glyphs, label: words.join(' · '), ring: hazard || (stars.flags & STAR_FLAG_STORM) !== 0 };
}

/** The glyph for what limits a rated hour; a hour without thermals shows none. */
const FACTOR_GLYPH: Partial<Record<StarFactor, GlyphId>> = {
  ...HAZARD_GLYPH, climb: 'climb', 'strong-thermals': 'climb', height: 'lift', night: 'moon',
  'spreading-out': 'clouds', 'low-cloud': 'clouds', 'cloud-too-low': 'clouds'
};
/** Shown stars as the legend writes them: `3½`, `½`, `5`. */
const starFigure = (stars: number): string => String(stars).replace(/^0(?=\.)/, '').replace('.5', '½');

/** The rated hour's `★3½` and the glyph of what limits it, with the reason in its title; null on a hazard or without a rating. */
export function StarBadge({ stars }: { stars: PointCardStars | null | undefined }) {
  if (stars?.status !== 'valid' || stars.stars === null) return null;
  const glyph = stars.factor && FACTOR_GLYPH[stars.factor];
  return (
    <span class="point-stars" role="img" aria-label={stars.text} title={stars.text}>
      ★{starFigure(stars.stars)}
      {glyph ? <Glyph id={glyph} width={13} height={13} data-warn={stars.factor === 'strong-thermals' ? '' : undefined} /> : null}
    </span>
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

/** The rose in words: the ground wind and gust, then the launch's sectors and where they come from. */
export function roseLabel(values: PointCardValues | null, units: UnitSystem, sectors?: number, sectorsEstimated = false): string {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const point = from === null ? null : compassPoint(from);
  const wind = mps === null ? 'Ground wind unavailable'
    : `Wind ${point ? `from the ${COMPASS_WORDS[point]}, ` : ''}${speed(mps, units)} ${windSpeedUnitLabel(units)}${gust === null ? '' : `, gusts ${speed(gust, units)}`}`;
  return sectors ? `${wind}. ${formatWind(sectors, sectorsEstimated)}` : wind;
}

/**
 * The ground-wind dial: the face takes the wind's barb colour and the ring the gust's, so a gusty hour reads as a
 * hotter ring round a calmer face; the speed, its unit and the gust sit in the middle, the wedge sits on the rim the
 * wind comes from and a tick marks north. The launch's sectors ring the outside.
 */
function WindRose({ values, units, sectors, sectorsEstimated, hazard }: { values: PointCardValues | null; units: UnitSystem; sectors?: number; sectorsEstimated?: boolean; hazard: boolean }) {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const label = roseLabel(values, units, sectors, sectorsEstimated);
  // The ring takes the gust's colour only where the gust stands out from the ground wind.
  const face = windSwatch(mps), ring = gustStandsOut(mps && mps * KNOTS_PER_MPS, gust && gust * KNOTS_PER_MPS) ? windSwatch(gust) : face;
  return (
    <svg class="point-rose" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label={label} style={face ? { '--swatch-ink': face.ink } : undefined}>
      <defs>
        <pattern id="point-rose-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.5" height="3" fill={LAUNCH_GREEN} /></pattern>
      </defs>
      {sectors ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const level = sectorLevel(sectors, i);
        return level === 2 || level === 1 ? <path key={`s${i}`} d={sectorPath(i)} fill="none" stroke={level === 2 ? LAUNCH_GREEN : 'url(#point-rose-hatch)'} stroke-width="4.5" /> : null;
      }) : null}
      <circle cx="32" cy="32" r="23.5" class="rose-ring" data-hazard={hazard ? '' : undefined} style={ring ? { '--swatch-bg': ring.bg } : undefined} />
      <circle cx="32" cy="32" r="19" class="rose-face" style={face ? { '--swatch-bg': face.bg } : undefined} />
      <path class="rose-north" d="M32 8.5v4" stroke-width="1.6" />
      {from === null ? null : <path class="rose-wedge" transform={`rotate(${from.toFixed(1)} 32 32)`} d="M32 15L28.2 8.8H35.8Z" stroke-width="0.8" />}
      <text x="32" y={gust === null ? 34 : 30.5} class="rose-num" font-size="14">{speed(mps, units)}</text>
      {mps === null ? null : <text x="32" y={gust === null ? 42 : 37.5} class="rose-num" font-size="7" opacity="0.75">{windSpeedUnitLabel(units)}</text>}
      {gust === null ? null : <text x="32" y="48" class="rose-num" font-size="11">G{speed(gust, units)}</text>}
    </svg>
  );
}

/** The point card: place, the ground-wind dial, lift and climb in the Windgram's colours, and the Windgram and Models actions. */
function Card(props: PointCardProps) {
  const { values, units } = props;
  const lift = props.reference === 'msl' ? values?.liftMslM ?? null : values?.liftAglM ?? null;
  const hazard = pointHazard(values?.stars);
  const sub = [props.elevationM === null ? '' : formatAltitude(props.elevationM, units), props.hour].filter(Boolean).join(' · ');
  return (
    <section id="point-summary" class="point-summary" aria-label={`Point forecast${props.place ? `, ${props.place}` : ''}`} hidden={!props.open} tabIndex={-1}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !props.actionsOff) { event.preventDefault(); props.onAction('windgram'); } }}>
      <span class="point-summary-tail" aria-hidden="true" />
      <header class="point-summary-head">
        {props.place ? (
          <Glyph id="launch" class="point-launch" width={16} height={16} />
        ) : null}
        {props.place ? <span class="point-summary-place" title={props.place}>{props.place}</span> : null}
        <span class="point-summary-sub" data-lead={props.place ? undefined : ''}>{sub}</span>
        {props.starsShown ? <StarBadge stars={values?.stars} /> : null}
        {hazard ? <span class="point-hazard" role="img" aria-label={hazard.label} title={hazard.label}>{hazard.glyphs.map(glyph => <Glyph key={glyph} id={glyph} width={14} height={14} stroke-width="2.2" />)}</span> : null}
        <span class="point-head-tools">
          {POINT_ACTIONS.filter(action => action.inHead).map(action => (
            <button key={action.id} type="button" class="point-close" data-point-action={action.id} aria-label={action.hint}
              aria-disabled={props.actionsOff ? 'true' : undefined} title={props.actionsOff ?? action.hint}
              onClick={() => { if (!props.actionsOff) props.onAction(action.id); }}>
              <Glyph id={action.glyph} width={14} height={14} />
            </button>
          ))}
          <button type="button" id="point-copy" class="point-close" aria-label="Copy coordinates" title="Copy coordinates" onClick={props.onCopy}>
            <Glyph id="copy" width={14} height={14} />
          </button>
          <button type="button" id="point-close" class="point-close" aria-label="Close point forecast" onClick={props.onClose}>
            <Glyph id="close" width={12} height={12} />
          </button>
        </span>
      </header>
      <div class="point-summary-body">
        <WindRose values={values} units={units} sectors={props.sectors} sectorsEstimated={props.sectorsEstimated} hazard={hazard?.ring ?? false} />
        {props.failed ? (
          <p class="point-summary-failed" role="status">Forecast unavailable</p>
        ) : (
          <div class="point-summary-lines">
            <div class="point-line">
              {values?.cloudBase
                ? <span class="point-line-lead" title="Cloud base"><Glyph id="clouds" width={15} height={15} /><span class="sr-only">Cloud base</span></span>
                : <span class="tol-badge" title="Top of usable lift">▲ TOL</span>}
              {values?.noLift ? <span class="point-muted">No lift</span>
                : <span>{formatAltitude(lift, units).replace('—', '–')} <span class="point-ref">{props.reference.toUpperCase()}</span></span>}
            </div>
            <div class="point-line">
              <span class="point-line-lead" title="Climb"><Glyph id="climb" width={15} height={15} /><span class="sr-only">Climb</span></span>
              <Pill text={formatClimbRate(values?.climbMps ?? null, units).replace('—', '–')} swatch={climbSwatch(values?.climbMps ?? null)} />
            </div>
          </div>
        )}
        <div class="point-actions">
          {POINT_ACTIONS.filter(action => !action.inHead).map(action => (
            <button key={action.id} type="button" class="point-action" data-point-action={action.id}
              aria-disabled={props.actionsOff ? 'true' : undefined} title={props.actionsOff ?? action.hint}
              onClick={() => { if (!props.actionsOff) props.onAction(action.id); }}>
              <Glyph id={action.glyph} width={13} height={13} />{action.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}

/** The card for the store's point while its Windgram is closed. */
export function PointCard({ store, commands }: { store: PreviewStore; commands: PreviewCommands }) {
  const point = store.view.point.value, forecast = store.view.forecast.value, intent = store.view.intent.value;
  return (
    <Card
      open={point.open && !point.expanded}
      place={point.site ? point.location : ''}
      sectors={point.site?.wind}
      sectorsEstimated={point.site?.windEstimated}
      elevationM={point.elevationM ?? null}
      hour={point.validMs == null ? '' : cardHour(point.validMs, forecast.timeZone)}
      values={point.card ?? null}
      failed={point.failed ?? false}
      units={intent.units}
      reference={intent.reference}
      actionsOff={forecast.expired ? 'This run has expired' : forecast.pendingModel !== null ? 'Loading the model' : null}
      onClose={commands.closePoint}
      onAction={commands.pointAction}
      onCopy={commands.copyPointCoords}
      starsShown={intent.customLayer === 'star-rating'}
    />
  );
}
