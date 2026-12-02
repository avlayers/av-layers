import {
  formatAltitude, formatClimbRate, timeZoneOffsetMinutesAt, STAR_FLAG_STORM, STAR_FLAG_UNSTABLE, STAR_FLAG_WET, type PointCardStars, type PointCardValues, type StarFactor, type UnitSystem
} from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import type { ComponentChildren } from 'preact';
import type { AltitudeReference } from '../../layers/registry';
import { POINT_ACTIONS, type PointActionId } from './point-actions';

interface PointCardProps {
  readonly open: boolean;
  /** Launch name, or the point's coordinates. */
  readonly location: string;
  readonly launch: boolean;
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
}

/** Where a capped value is marked: on a value, the rose's gust, or a glyph after the star. */
type Mark = 'climb' | 'lift' | 'gust' | 'wind' | 'cloud' | 'rain' | 'storm';
const CAP_MARK: Partial<Record<StarFactor, Mark>> = {
  climb: 'climb', 'strong-thermals': 'climb', height: 'lift', gusts: 'gust', 'wind-low': 'wind', 'wind-aloft': 'wind',
  'spreading-out': 'cloud', 'low-cloud': 'cloud', rain: 'rain', storms: 'storm', 'storm-nearby': 'storm'
};
/** Factors that mean no stars at all: a grey star and "–". */
const NO_STARS: ReadonlySet<StarFactor> = new Set(['night', 'no-thermals', 'cloud-too-low']);
const HAZARD_WORD: Partial<Record<StarFactor, string>> = {
  storm: 'Storm', storms: 'Storm', 'storm-nearby': 'Storm', showers: 'Showers', rain: 'Rain', gusts: 'Gusts', 'wind-low': 'Wind'
};
const COMPASS_WORDS: Record<string, string> = {
  N: 'north', NE: 'north-east', E: 'east', SE: 'south-east', S: 'south', SW: 'south-west', W: 'west', NW: 'north-west'
};

const STAR_POINTS = '12,2.6 15.29,8.07 21.51,9.51 17.33,14.33 17.88,20.69 12,18.2 6.12,20.69 6.67,14.33 2.49,9.51 8.71,8.07';

export function StarGlyph({ size = 22, grey = false }: { size?: number; grey?: boolean }) {
  return (
    <svg class="star-glyph" width={size} height={size} viewBox="0 0 24 24" aria-hidden="true">
      <polygon points={STAR_POINTS} fill={grey ? '#e6eaef' : '#ffc83d'} stroke={grey ? '#c3cbd4' : '#e0a106'} stroke-width="2.2" stroke-linejoin="round" />
    </svg>
  );
}

const GLYPH_PATHS: Record<'wind' | 'cloud' | 'rain' | 'storm' | 'gust', ComponentChildren> = {
  wind: <path d="M3 7.2h12.2a2.4 2.4 0 1 0-2.1-3.5M3 12h15.2a2.4 2.4 0 1 1-2.1 3.5M3 16.8h8.8" />,
  cloud: <path d="M6.4 17.8h11.1a3.8 3.8 0 0 0 .5-7.56A5.3 5.3 0 0 0 7.5 8.9a3.6 3.6 0 0 0-1.1 8.9Z" />,
  rain: <><path d="M6.4 13h10.9a3.3 3.3 0 0 0 .4-6.56A4.6 4.6 0 0 0 8.2 5.2 3.2 3.2 0 0 0 6.4 13Z" /><path d="m8.6 15.8-1.5 3.9M12.6 15.8l-1.5 3.9M16.6 15.8l-1.5 3.9" /></>,
  storm: <path d="M13.5 2 5 13.5h6L10 22l9-12h-6.2z" fill="currentColor" stroke="none" />,
  gust: <path d="M3 12h4l2.5-6 4 12 2.5-6H21" />
};

function Glyph({ kind, tone, label }: { kind: keyof typeof GLYPH_PATHS; tone: 'cap' | 'hazard'; label: string }) {
  return (
    <svg class={`point-glyph is-${tone}`} width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" role="img" aria-label={label}>
      <title>{label}</title>{GLYPH_PATHS[kind]}
    </svg>
  );
}

/** The card's hour, "15:00", on the map's clock so it reads like the dock. */
export function cardHour(validMs: number, timeZone: string): string {
  return new Date(validMs + timeZoneOffsetMinutesAt(validMs, timeZone) * 60_000).toISOString().slice(11, 16);
}

/** The ✕ of both point close buttons. */
export function CloseGlyph() {
  return <svg width="12" height="12" viewBox="0 0 12 12" stroke="currentColor" stroke-width="2" stroke-linecap="round" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8" /></svg>;
}

const speed = (mps: number | null, units: UnitSystem): string => mps === null ? '–' : String(displayedWindSpeed(mps, units) ?? '–');

/** Arc of one launch sector on the rose's rim, `index` 0 (N) to 7 clockwise. */
function sectorPath(index: number): string {
  const radius = 53, from = (index * 45 - 22.5 - 90) * Math.PI / 180, to = (index * 45 + 22.5 - 90) * Math.PI / 180;
  const at = (angle: number) => `${(60 + radius * Math.cos(angle)).toFixed(1)} ${(60 + radius * Math.sin(angle)).toFixed(1)}`;
  return `M${at(from)} A${radius} ${radius} 0 0 1 ${at(to)}`;
}

/** The ground-wind rose: the wedge sits on the rim the wind comes from, pointing in. */
function WindRose({ values, units, sectors, hazard, gustCapped }: {
  values: PointCardValues | null; units: UnitSystem; sectors?: number; hazard: boolean; gustCapped: boolean;
}) {
  const from = values?.windFromDeg ?? null, mps = values?.windMps ?? null, gust = values?.gustMps ?? null;
  const point = from === null ? null : compassPoint(from);
  const unit = windSpeedUnitLabel(units);
  const label = mps === null ? 'Ground wind unavailable'
    : `Wind ${point ? `from the ${COMPASS_WORDS[point]}, ` : ''}${speed(mps, units)} ${unit}${gust === null ? '' : `, gusts ${speed(gust, units)}`}`;
  return (
    <svg class="point-rose" viewBox="0 0 120 120" width="120" height="120" role="img" aria-label={label}>
      <defs>
        <pattern id="point-rose-hatch" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2" height="4" fill="#2f9e57" /></pattern>
      </defs>
      <circle cx="60" cy="60" r="46" class={hazard ? 'rose-face is-hazard' : 'rose-face'} />
      {[0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const angle = (i * 45 - 90) * Math.PI / 180, inner = 40, outer = i % 2 ? 44 : 46;
        return <path key={i} class={i === 0 ? 'rose-tick is-north' : 'rose-tick'} d={`M${(60 + inner * Math.cos(angle)).toFixed(1)} ${(60 + inner * Math.sin(angle)).toFixed(1)} L${(60 + outer * Math.cos(angle)).toFixed(1)} ${(60 + outer * Math.sin(angle)).toFixed(1)}`} />;
      })}
      {sectors ? [0, 1, 2, 3, 4, 5, 6, 7].map(i => {
        const level = sectors >> (2 * i) & 3;
        return level === 2 || level === 1 ? <path key={`s${i}`} d={sectorPath(i)} fill="none" stroke={level === 2 ? '#2f9e57' : 'url(#point-rose-hatch)'} stroke-width="7" /> : null;
      }) : null}
      {from === null ? null : <path class="rose-wedge" transform={`rotate(${from.toFixed(1)} 60 60)`} d="M60 30 L52.5 15 L67.5 15 Z" />}
      <text x="60" y="45" class="rose-dir">{point ?? ''}</text>
      <text x="60" y="70" class="rose-speed">{speed(mps, units)}</text>
      <text x="60" y="88" class={gustCapped ? 'rose-gust is-cap' : 'rose-gust'}>{`G ${speed(gust, units)}`}</text>
      <text x="60" y="98" class="rose-unit">{unit}</text>
    </svg>
  );
}

/** The star line: "★ 3" with what caps it marked, or a hazard's word; empty (same height) without the star rating. */
function StarLine({ stars }: { stars: PointCardStars | null | undefined }) {
  if (!stars) return <div class="point-stars" />;
  const factor = stars.factor, mark = factor ? CAP_MARK[factor] : undefined;
  const glyphs: ComponentChildren[] = [];
  if (stars.status === 'hazard') {
    return (
      <div class="point-stars" title={stars.text}>
        <StarGlyph grey /><span class="point-stars-value is-none">–</span>
        <span class="point-hazard"><Glyph kind={factor === 'rain' || factor === 'showers' ? 'rain' : factor === 'gusts' ? 'gust' : factor === 'wind-low' ? 'wind' : 'storm'} tone="hazard" label="Hazard" />{HAZARD_WORD[factor ?? 'storm'] ?? 'Hazard'}</span>
      </div>
    );
  }
  const none = stars.status !== 'valid' || (factor !== null && NO_STARS.has(factor));
  if (mark === 'wind' || mark === 'cloud' || mark === 'rain' || mark === 'storm') glyphs.push(<Glyph key="cap" kind={mark} tone="cap" label={stars.text} />);
  if (stars.flags & STAR_FLAG_STORM && mark !== 'storm') glyphs.push(<Glyph key="storm" kind="storm" tone="hazard" label="Storm nearby" />);
  if (stars.flags & STAR_FLAG_WET && mark !== 'rain') glyphs.push(<Glyph key="wet" kind="rain" tone="cap" label="Rain" />);
  if (stars.flags & STAR_FLAG_UNSTABLE) glyphs.push(<Glyph key="unstable" kind="gust" tone="cap" label="Unstable air" />);
  const unknown = factor === 'hazard-data-missing';
  return (
    <div class="point-stars" title={stars.text}>
      <StarGlyph grey={none} />
      <span class={none || unknown ? 'point-stars-value is-none' : 'point-stars-value'}>{none || stars.stars === null ? '–' : String(stars.stars)}</span>
      {unknown ? <span class="point-stars-unknown" aria-hidden="true">?</span> : null}
      {glyphs.length ? <span class="point-stars-glyphs">{glyphs}</span> : null}
      <span class="sr-only">{stars.text}</span>
    </div>
  );
}

/** The point card: place, a ground-wind rose, stars, lift and climb, and the Windgram and Models actions. */
export function PointCard(props: PointCardProps) {
  const { values, units } = props;
  const stars = values?.stars ?? null, cap = stars?.status === 'valid' && stars.factor ? CAP_MARK[stars.factor] : undefined;
  const lift = props.reference === 'msl' ? values?.liftMslM ?? null : values?.liftAglM ?? null;
  const sub = [props.elevationM === null ? '' : formatAltitude(props.elevationM, units), props.hour].filter(Boolean).join(' · ');
  const value = (text: string, capped: boolean) => <span class={capped ? 'point-value is-cap' : 'point-value'}>{text}</span>;
  return (
    <section id="point-summary" class="point-summary" aria-label={`Point forecast, ${props.location}`} hidden={!props.open} tabIndex={-1}
      onKeyDown={event => { if (event.key === 'Enter' && event.target === event.currentTarget && !props.actionsOff) { event.preventDefault(); props.onAction('windgram'); } }}>
      <span class="point-summary-tail" aria-hidden="true" />
      <header class="point-summary-head">
        {props.launch ? (
          <svg class="point-launch" width="18" height="18" viewBox="0 0 24 24" aria-hidden="true">
            <path d="M3 10c2-5 16-5 18 0" fill="none" stroke="#c4421a" stroke-width="2.2" stroke-linecap="round" /><path d="M4 10l8 9 8-9M12 10v9" fill="none" stroke="#c4421a" stroke-width="1.4" />
          </svg>
        ) : null}
        <span class="point-summary-place">{props.location}</span>
        <span class="point-summary-sub">{sub}</span>
        <button type="button" id="point-close" class="point-close" aria-label="Close point forecast" onClick={props.onClose}>
          <CloseGlyph />
        </button>
      </header>
      <div class="point-summary-body">
        <WindRose values={values} units={units} sectors={props.sectors} hazard={stars?.status === 'hazard'} gustCapped={cap === 'gust'} />
        <div class="point-summary-lines">
          {props.failed ? (
            <p class="point-summary-failed" role="status">Forecast unavailable</p>
          ) : (
            <>
              <StarLine stars={stars} />
              {values?.noLift ? <div class="point-line">No lift</div>
                : <div class="point-line">Lift {value(formatAltitude(lift, units).replace('—', '–'), cap === 'lift')} <span class="point-ref">{props.reference.toUpperCase()}</span></div>}
              <div class="point-line">Climb {value(formatClimbRate(values?.climbMps ?? null, units).replace('—', '–'), cap === 'climb')}</div>
            </>
          )}
          <div class="point-actions">
            {POINT_ACTIONS.map(action => (
              <button key={action.id} type="button" class="point-action" data-point-action={action.id}
                aria-disabled={props.actionsOff ? 'true' : undefined} title={props.actionsOff ?? action.hint}
                onClick={() => { if (!props.actionsOff) props.onAction(action.id); }}>
                <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" aria-hidden="true"><path d={action.glyph} /></svg>{action.label}
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
