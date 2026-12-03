import { formatAltitude, formatClimbRate, type RouteSampleValues, type UnitSystem } from '@av/client';
import { CLIMB_BANDS, compassPoint, displayedWindSpeed, KNOTS_PER_MPS, windBarbSpeedColor, windSpeedUnitLabel } from '@av/contracts/units';
import { useEffect, useRef, useState } from 'preact/hooks';
import type { AltitudeReference } from '../../layers/registry';
import { cardHour, HAZARD_WORD } from '../point/point-card';
import { alongTrackMps, bearingDeg, type RouteSample, type Turnpoint } from './route-model';

/** The forecast and ground along one route, as the strip draws them. */
export interface RouteProfile {
  readonly points: readonly Turnpoint[];
  readonly cumulative: readonly number[];
  readonly startMs: number;
  readonly speedMps: number;
  readonly samples: readonly RouteSample[];
  readonly values: readonly (RouteSampleValues | null)[];
  /** Ground (m MSL, NaN unknown) at `groundAt` metres along the route. */
  readonly groundAt: readonly number[];
  readonly ground: Float32Array;
  /** Ground at each turnpoint, for export. */
  readonly turnpointGround: readonly number[];
}

const HALF = 112, FULL = 200, TOP = 20, BOTTOM = 18, LEFT = 4, RIGHT = 4, STATUS = 5;
/** Missing storm data is no data on the bar, not a hazard. */
const isHazard = (value: RouteSampleValues | null | undefined) => !!value?.hazard && value.hazard !== 'hazard-data-missing';

const climbColour = (mps: number) => (CLIMB_BANDS.find(band => mps < band.maxMps) ?? CLIMB_BANDS.at(-1)!).color;

/**
 * The route's cross-section at each sample's ETA: ground, the lift band in the Windgram's climb colours up to
 * the top of lift (or cloud base), cloud base, a status line (no lift hatched, no data grey, hazards red),
 * turnpoints with their ETAs, and per leg the boundary-layer wind with its along-track part.
 */
export function RouteProfileChart({ profile, units, reference, timeZone, tall, onScrub }: {
  profile: RouteProfile; units: UnitSystem; reference: AltitudeReference; timeZone: string; tall: boolean; onScrub(atM: number | null): void;
}) {
  const HEIGHT = tall ? FULL : HALF;
  const host = useRef<HTMLDivElement>(null);
  const [width, setWidth] = useState(600), [cursor, setCursor] = useState<number | null>(null);
  useEffect(() => {
    const node = host.current;
    if (!node || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(() => setWidth(Math.max(160, node.clientWidth)));
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  const { samples, values, cumulative, ground, groundAt } = profile, length = cumulative.at(-1) ?? 0;
  const plotW = width - LEFT - RIGHT, plotBottom = HEIGHT - BOTTOM - STATUS - 2;
  let low = Infinity, high = -Infinity;
  for (const g of ground) if (Number.isFinite(g)) { low = Math.min(low, g); high = Math.max(high, g); }
  for (const v of values) if (v?.liftMslM != null) high = Math.max(high, v.liftMslM);
  if (!Number.isFinite(low)) { low = 0; high = Math.max(high, 1000); }
  low = Math.max(0, low - 150); high = Math.max(high + 200, low + 800);
  const x = (atM: number) => LEFT + (length > 0 ? atM / length : 0) * plotW;
  const y = (m: number) => TOP + (1 - Math.min(1, Math.max(0, (m - low) / (high - low)))) * (plotBottom - TOP);
  const groundAtM = (atM: number) => {
    const i = Math.min(groundAt.length - 1, Math.max(0, Math.round(atM / (length || 1) * (groundAt.length - 1))));
    return ground[i]!;
  };
  // Each sample owns the span halfway to its neighbours.
  const span = (i: number) => [i === 0 ? 0 : (samples[i - 1]!.atM + samples[i]!.atM) / 2, i === samples.length - 1 ? length : (samples[i]!.atM + samples[i + 1]!.atM) / 2] as const;
  const groundPath = `M${x(0)},${plotBottom}${groundAt.map((atM, i) => `L${x(atM).toFixed(1)},${(Number.isFinite(ground[i]!) ? y(ground[i]!) : plotBottom).toFixed(1)}`).join('')}L${x(length)},${plotBottom}Z`;

  const legs = profile.points.slice(1).map((to, leg) => {
    const from = profile.points[leg]!, course = bearingDeg(from, to);
    let sum = 0, n = 0, u = 0, v = 0;
    samples.forEach((sample, i) => {
      const value = values[i];
      if (sample.leg !== leg || value?.windMps == null || value.windFromDeg == null) return;
      sum += alongTrackMps(value.windMps, value.windFromDeg, course); n++;
      u += -value.windMps * Math.sin(value.windFromDeg * Math.PI / 180); v += -value.windMps * Math.cos(value.windFromDeg * Math.PI / 180);
    });
    const mean = n ? Math.hypot(u / n, v / n) : null, toward = n ? (Math.atan2(u, v) * 180 / Math.PI + 360) % 360 : null;
    return { mid: (cumulative[leg]! + cumulative[leg + 1]!) / 2, along: n ? sum / n : null, toward, mean, wide: x(cumulative[leg + 1]!) - x(cumulative[leg]!) };
  });

  const hourTicks: { atM: number; label: string }[] = [];
  const endMs = profile.startMs + length / profile.speedMps * 1000;
  for (let ms = Math.ceil(profile.startMs / 3_600_000) * 3_600_000; ms <= endMs; ms += 3_600_000) {
    hourTicks.push({ atM: (ms - profile.startMs) / 1000 * profile.speedMps, label: cardHour(ms, timeZone).slice(0, 2) });
  }
  const scrubIndex = cursor === null ? null : samples.reduce((best, sample, i) => Math.abs(sample.atM - cursor) < Math.abs(samples[best]!.atM - cursor) ? i : best, 0);
  const scrub = (event: PointerEvent) => {
    const box = (event.currentTarget as SVGElement).getBoundingClientRect();
    const atM = Math.min(length, Math.max(0, (event.clientX - box.left - LEFT) / plotW * length));
    setCursor(atM); onScrub(atM);
  };
  const leave = () => { setCursor(null); onScrub(null); };

  return (
    <div class="route-profile" ref={host}>
      <svg width={width} height={HEIGHT} role="img" aria-label="Route profile: ground, lift, cloud base and wind at each point's arrival time"
        onPointerMove={scrub} onPointerDown={scrub} onPointerLeave={leave} onPointerCancel={leave}>
        <defs>
          <pattern id="route-nolift" width="4" height="4" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="1.6" height="4" class="route-nolift-ink" /></pattern>
          <pattern id="route-hazard" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)"><rect width="2.4" height="6" class="route-hazard-ink" /></pattern>
        </defs>
        {samples.map((sample, i) => {
          const value = values[i], [a, b] = span(i), x0 = x(a), w = Math.max(0.5, x(b) - x0);
          if (value?.liftMslM == null || value.climbMps === null) return null;
          const top = value.cloudBaseM !== null ? Math.min(value.liftMslM, value.cloudBaseM) : value.liftMslM;
          // Under a hazard the lift shows as a red hatch, never as a good-climb colour.
          return <rect key={`l${i}`} x={x0} y={y(top)} width={w + 0.3} height={Math.max(0, plotBottom - y(top))} fill={isHazard(value) ? 'url(#route-hazard)' : climbColour(value.climbMps)} opacity="0.85" />;
        })}
        <path d={groundPath} class="route-ground" />
        {samples.map((sample, i) => {
          const value = values[i];
          if (value?.cloudBaseM == null) return null;
          const [a, b] = span(i), base = y(value.cloudBaseM);
          return base > TOP - 4 ? <line key={`c${i}`} x1={x(a)} x2={x(b)} y1={base} y2={base} class="route-cloud" /> : null;
        })}
        {samples.map((sample, i) => {
          const value = values[i], [a, b] = span(i);
          const state = isHazard(value) ? 'hazard' : !value?.covered || value.hazard ? 'none' : value.noLift ? 'nolift' : null;
          return state ? <rect key={`s${i}`} x={x(a)} y={plotBottom + 2} width={Math.max(1, x(b) - x(a))} height={STATUS} class="route-status" data-status={state} /> : null;
        })}
        {hourTicks.map(tick => (
          <g key={`h${tick.atM}`} class="route-hour">
            <line x1={x(tick.atM)} x2={x(tick.atM)} y1={HEIGHT - BOTTOM + 1} y2={HEIGHT - BOTTOM + 4} />
            <text x={x(tick.atM)} y={HEIGHT - 3}>{tick.label}</text>
          </g>
        ))}
        {profile.points.map((point, i) => {
          const at = x(cumulative[i]!), anchor = i === 0 ? 'start' : i === profile.points.length - 1 ? 'end' : 'middle';
          return (
            <g key={`t${i}`} class="route-tp">
              <line x1={at} x2={at} y1={TOP - 4} y2={plotBottom} />
              <text x={at + (i === 0 ? 1 : i === profile.points.length - 1 ? -1 : 0)} y={13} text-anchor={anchor}>{i + 1}</text>
            </g>
          );
        })}
        {legs.map((leg, i) => leg.along === null || leg.wide < 86 ? null : (
          <g key={`w${i}`} class="route-leg" transform={`translate(${x(leg.mid).toFixed(1)},11)`}>
            <g transform={`rotate(${leg.toward!.toFixed(0)})`}><path d="M0,-5.5 L3.6,3.5 L0,1.6 L-3.6,3.5 Z" fill={windBarbSpeedColor((leg.mean ?? 0) * KNOTS_PER_MPS)} class="route-leg-arrow" /></g>
            <text x="8" y="4" data-head={leg.along < 0 ? '' : undefined}>{`${signed(leg.along, units)} ${windSpeedUnitLabel(units)}`}<title>{leg.along < 0 ? 'Headwind along the leg' : 'Tailwind along the leg'}</title></text>
          </g>
        ))}
        <text x={LEFT + 5} y={plotBottom - 3} class="route-axis">{`${formatAltitude(roundShown(low, units), units)} MSL`}</text>
        <text x={LEFT + 5} y={TOP + 10} class="route-axis">{`${formatAltitude(roundShown(high, units), units)} MSL`}</text>
        {cursor !== null ? <line x1={x(cursor)} x2={x(cursor)} y1={TOP - 4} y2={plotBottom + STATUS + 2} class="route-cursor" /> : null}
      </svg>
      {scrubIndex !== null ? <p class="route-tile">{tile(samples[scrubIndex]!, values[scrubIndex] ?? null, groundAtM(samples[scrubIndex]!.atM), units, reference, timeZone)}</p> : null}
    </div>
  );
}

/** `m` rounded to 100 m or 500 ft as shown, so axis labels read as round figures. */
function roundShown(m: number, units: UnitSystem): number {
  const step = units === 'imperial' ? 500 * 0.3048 : 100;
  return Math.round(m / step) * step;
}

function signed(mps: number, units: UnitSystem): string {
  const shown = displayedWindSpeed(Math.abs(mps), units) ?? 0;
  return shown === 0 ? '0' : `${mps < 0 ? '−' : '+'}${shown}`;
}

/** The scrub readout: ETA, distance, lift top, climb, BL wind and any hazard. */
function tile(sample: RouteSample, value: RouteSampleValues | null, groundM: number, units: UnitSystem, reference: AltitudeReference, timeZone: string): string {
  // A hazard leads, in the point card's words.
  const parts = value?.hazard ? [HAZARD_WORD[value.hazard] ?? 'Hazard'] : [];
  parts.push(cardHour(sample.etaMs, timeZone), units === 'imperial' ? `${(sample.atM / 1609.344).toFixed(1)} mi` : `${(sample.atM / 1000).toFixed(1)} km`);
  if (!value || !value.covered) parts.push(sample.frame ? 'No data' : 'Past the forecast');
  else if (value.noLift) parts.push('No lift');
  else {
    const top = reference === 'msl' ? value.liftMslM : value.liftAglM ?? (value.liftMslM !== null && Number.isFinite(groundM) ? value.liftMslM - groundM : null);
    if (top !== null) parts.push(`▲ ${formatAltitude(top, units)} ${reference.toUpperCase()}`);
    if (value.climbMps !== null) parts.push(`climb ${formatClimbRate(value.climbMps, units)}`);
  }
  if (value?.cloudBaseM != null) parts.push(`base ${formatAltitude(value.cloudBaseM, units)}`);
  if (value?.windMps != null) parts.push(`BL ${value.windFromDeg === null ? '' : `${compassPoint(value.windFromDeg)} `}${displayedWindSpeed(value.windMps, units) ?? 0} ${windSpeedUnitLabel(units)}`);
  return parts.join(' · ');
}
