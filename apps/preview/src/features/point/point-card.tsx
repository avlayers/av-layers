import { formatAltitude, formatClimbRate, timeZoneOffsetMinutesAt, STAR_FLAG_STORM, STAR_WHY, type PointCardStars, type PointCardValues, type StarFactor, type UnitSystem } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { fieldButton, weatherChannel } from '../../layers/channels';
import { Glyph } from '../controls/field-row';
import type { AltitudeReference } from '../../layers/registry';
import { POINT_ACTIONS, type PointActionId } from './point-actions';
import { climbSwatch, windSwatch, type Swatch } from './tier-colours';

interface PointCardProps {
  readonly open: boolean;
  /** Launch name, or empty for a point that is no launch. */
  readonly place: string;
  /** The launch's wind sectors (`Site.wind`). */
  readonly sectors?: number;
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
}

const STORM_NEARBY = 'Storm nearby';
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

/** The ✕ of both point close buttons. */
export function CloseGlyph() {
  return <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg>;
}

const speed = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');

/** A hazard the stars name as a short word and its full reason, or null. */
function pointHazard(stars: PointCardStars | null | undefined): { word: string; why: string | null } | null {
  if (!stars) return null;
  if (stars.status === 'hazard') return { word: stars.factor ? HAZARD_WORD[stars.factor] ?? 'Hazard' : 'Hazard', why: stars.factor ? STAR_WHY[stars.factor] : null };
  return stars.flags & STAR_FLAG_STORM ? { word: STORM_NEARBY, why: STAR_WHY['storm-nearby'] } : null;
}

/** A value on the Windgram's colour for it. */
const Pill = ({ text, swatch }: { text: string; swatch: Swatch | null }) =>
  <span class="tier-pill" style={swatch ? { background: swatch.bg, color: swatch.ink } : undefined}>{text}</span>;

/** Arc of one launch sector on the rose's rim, `index` 0 (N) to 7 clockwise. */
function sectorPath(index: number): string {
  const radius = 29, from = (index * 45 - 22.5 - 90) * Math.PI / 180, to = (index * 45 + 22.5 - 90) * Math.PI / 180;
  const at = (angle: number) => `${(32 + radius * Math.cos(angle)).toFixed(1)} ${(32 + radius * Math.sin(angle)).toFixed(1)}`;
  return `M${at(from)} A${radius} ${radius} 0 0 1 ${at(to)}`;
}

/** The ground-wind rose: the wedge sits on the rim the wind comes from, coloured by its barb tier; the compass point in the middle. */
function WindRose({ values, units, sectors, hazard }: { values: PointCardValues | null; units: UnitSystem; sectors?: number; hazard: boolean }) {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const point = from === null ? null : compassPoint(from);
  const label = mps === null ? 'Ground wind unavailable'
    : `Wind ${point ? `from the ${COMPASS_WORDS[point]}, ` : ''}${speed(mps, units)} ${windSpeedUnitLabel(units)}${gust === null ? '' : `, gusts ${speed(gust, units)}`}`;
  return (
    <svg class="point-rose" viewBox="0 0 64 64" width="64" height="64" role="img" aria-label={label}>
      <defs>
        <pattern id="point-rose-hatch" width="3" height="3" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.5" height="3" fill="#2f9e57" /></pattern>
      </defs>
      <circle cx="32" cy="32" r="24" class={hazard ? 'rose-face is-hazard' : 'rose-face'} />
      {[0, 2, 4, 6].map(i => <path key={i} class={i === 0 ? 'rose-tick is-north' : 'rose-tick'} transform={`rotate(${i * 45} 32 32)`} d="M32 8v3.5" />)}
      {sectors ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const level = sectors >> (2 * i) & 3;
        return level === 2 || level === 1 ? <path key={`s${i}`} d={sectorPath(i)} fill="none" stroke={level === 2 ? '#2f9e57' : 'url(#point-rose-hatch)'} stroke-width="4.5" /> : null;
      }) : null}
      {from === null ? null : <path class="rose-wedge" transform={`rotate(${from.toFixed(1)} 32 32)`} d="M32 19 L26.5 8.5 L37.5 8.5 Z" style={{ fill: windSwatch(mps)?.bg }} />}
      <text x="32" y="36" class="rose-dir">{point ?? ''}</text>
    </svg>
  );
}

/** The point card: place, a small ground-wind rose, wind, lift and climb in the Windgram's colours, and the Windgram and Models actions. */
export function PointCard(props: PointCardProps) {
  const { values, units } = props;
  const lift = props.reference === 'msl' ? values?.liftMslM ?? null : values?.liftAglM ?? null;
  const hazard = pointHazard(values?.stars);
  const sub = [props.elevationM === null ? '' : formatAltitude(props.elevationM, units), props.hour].filter(Boolean).join(' · ');
  const windMps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  return (
    <section id="point-summary" class="point-summary" aria-label={`Point forecast${props.place ? `, ${props.place}` : ''}`} hidden={!props.open} tabIndex={-1}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !props.actionsOff) { event.preventDefault(); props.onAction('windgram'); } }}>
      <span class="point-summary-tail" aria-hidden="true" />
      <header class="point-summary-head">
        {props.place ? (
          <svg class="point-launch" width="16" height="16" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 10c2-5 16-5 18 0" fill="none" stroke="#c4421a" stroke-width="2.2" stroke-linecap="round" /><path d="M4 10l8 9 8-9M12 10v9" fill="none" stroke="#c4421a" stroke-width="1.4" />
          </svg>
        ) : null}
        {props.place ? <span class="point-summary-place" title={props.place}>{props.place}</span> : null}
        <span class={props.place ? 'point-summary-sub' : 'point-summary-sub is-lead'}>{sub}</span>
        {hazard ? <span class="point-hazard" title={hazard.why ? `Hazard: ${hazard.why}` : undefined}>{hazard.word}</span> : null}
        <span class="point-head-tools">
          {POINT_ACTIONS.filter(action => action.inHead).map(action => (
            <button key={action.id} type="button" class="point-close" data-point-action={action.id} aria-label={action.hint}
              aria-disabled={props.actionsOff ? 'true' : undefined} title={props.actionsOff ?? action.hint}
              onClick={() => { if (!props.actionsOff) props.onAction(action.id); }}>
              <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d={action.glyph} /></svg>
            </button>
          ))}
          <button type="button" id="point-copy" class="point-close" aria-label="Copy coordinates" title="Copy coordinates" onClick={props.onCopy}>
            <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="8.5" y="8.5" width="12" height="12" rx="2.5" /><path d="M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5" /></svg>
          </button>
          <button type="button" id="point-close" class="point-close" aria-label="Close point forecast" onClick={props.onClose}>
            <CloseGlyph />
          </button>
        </span>
      </header>
      <div class="point-summary-body">
        <WindRose values={values} units={units} sectors={props.sectors} hazard={hazard !== null} />
        {props.failed ? (
          <p class="point-summary-failed" role="status">Forecast unavailable</p>
        ) : (
          <div class="point-summary-lines">
            <div class="point-line">
              <span class="point-line-lead" title="Ground wind"><Glyph shapes={weatherChannel('wind').glyph} size={15} /><span class="sr-only">Ground wind</span></span>
              <Pill text={`${speed(windMps, units)} ${windSpeedUnitLabel(units)}`} swatch={windSwatch(windMps)} />
              <Pill text={`G ${speed(gust, units)}`} swatch={windSwatch(gust)} />
            </div>
            <div class="point-line">
              <span class="tol-badge" title="Top of usable lift">▲ TOL</span>
              {values?.noLift ? <span class="point-muted">No lift</span>
                : <span>{formatAltitude(lift, units).replace('—', '–')} <span class="point-ref">{props.reference.toUpperCase()}</span></span>}
            </div>
            <div class="point-line">
              <span class="point-line-lead" title="Climb"><Glyph shapes={fieldButton('thermal-velocity').glyph} size={15} /><span class="sr-only">Climb</span></span>
              <Pill text={formatClimbRate(values?.climbMps ?? null, units).replace('—', '–')} swatch={climbSwatch(values?.climbMps ?? null)} />
            </div>
          </div>
        )}
        <div class="point-actions">
          {POINT_ACTIONS.filter(action => !action.inHead).map(action => (
            <button key={action.id} type="button" class="point-action" data-point-action={action.id}
              aria-disabled={props.actionsOff ? 'true' : undefined} title={props.actionsOff ?? action.hint}
              onClick={() => { if (!props.actionsOff) props.onAction(action.id); }}>
              <svg width="13" height="13" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d={action.glyph} /></svg>{action.label}
            </button>
          ))}
        </div>
      </div>
    </section>
  );
}
