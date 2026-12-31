import { baseUnitSystem, formatAltitude, formatClimbRate, windFromComponents, type DisplayUnits } from '@av/client';
import { compassPoint, displayedWindSpeed, KPH_PER_MPS, METRES_PER_MILE, windSpeedUnitLabel } from '@av/contracts/units';
import { GLIDE_POLAR_RANGES } from '@av/versions';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import { TermTip } from '../../ui/term-tip';
import { distanceText, formatClearance } from '../../ui/distance';
import type { HourJudgement } from './glide-hours';
import { sinkMs } from './glide-model';
import { arrivalColour, arrivalPosition, gradient, heightTicks } from './glide-scale';
import type { GlideMode, GlideSettings } from './glide-settings';
import { lowPoint, profilePoint, type footprint, type inspectGlide, type Launch, type GlideFlight, type Wind } from './glide-view';

interface PanelProps {
  at: Launch;
  ground: number | null;
  settings: GlideSettings;
  mode: GlideMode;
  judgement?: HourJudgement;
  pinned: boolean;
  wind?: Wind | null;
  status: string | null;
  area?: ReturnType<typeof footprint>;
  units: DisplayUnits;
  hit: ReturnType<typeof inspectGlide> | null;
  onMode(mode: GlideMode): void;
  onChange(settings: GlideSettings): void;
  onRelease(): void;
  onFit(): void;
  on3D?(): void;
  onShare?(): void;
  onClose(): void;
  onRetry(): void;
  onRoute?: () => void;
  onForecast(at: Launch): void;
  onProbe(at: Launch | null, label?: string): void;
  returning: boolean;
  pending: boolean;
}

const speed = (ms: number, units: DisplayUnits) => displayedWindSpeed(ms, units) + ' ' + windSpeedUnitLabel(units);
function windText(wind: Wind, units: DisplayUnits) {
  const flow = windFromComponents(wind.eastMs, wind.northMs);
  const direction = flow.directionDeg !== null && displayedWindSpeed(flow.speedMps!, units) ? compassPoint(flow.directionDeg, 16) + ' ' : '';
  return direction + speed(flow.speedMps!, units);
}
function areaText(m2: number, units: DisplayUnits) {
  const imperial = baseUnitSystem(units) === 'imperial', area = m2 / (imperial ? METRES_PER_MILE ** 2 : 1e6);
  return (area > 0 && area < 0.05 ? '<0.1' : area.toFixed(1)) + (imperial ? ' mi²' : ' km²');
}

function profile({ path, distance }: GlideFlight, low: ReturnType<typeof lowPoint>) {
  const floor = Math.min(...path.map(p => p.ground)), span = Math.max(1, path[0]!.altitude - floor), last = path.at(-1)!;
  const y = (m: number) => 60 - (m - floor) / span * 54;
  const points = (key: 'ground' | 'altitude') => path.map(p => (p.distance / distance * 300).toFixed(1) + ',' + y(p[key]).toFixed(1)).join(' ');
  return <svg class="glide-profile" viewBox="0 0 300 66" role="img" aria-label="Glide above terrain" preserveAspectRatio="none">
    <path stroke="var(--av-border)" stroke-dasharray="2 3" d="M0 20H300M0 40H300M0 60H300" />
    <polygon fill="var(--av-text-muted)" points={'0,66 ' + points('ground') + ' 300,66'} />
    <polyline fill="none" stroke="var(--av-highlight)" stroke-width="2.5" points={points('altitude')} />
    {low && <circle cx={low.distance / distance * 300} cy={y(low.altitude)} r="4" fill={arrivalColour(low.altitude - low.ground)} stroke="var(--av-halo)" />}
    <line stroke="var(--av-playhead)" stroke-width="4" x1="299" x2="299" y1={y(last.altitude)} y2={y(last.ground)} />
  </svg>;
}

const icon = (id: GlyphId, size: number) => <Glyph id={id} width={size} height={size} />;

function tool(title: string, id: GlyphId, size: number, onClick: () => void) {
  return <button type="button" title={title} aria-label={title} onClick={onClick}>{icon(id, size)}</button>;
}

function Inspection({ hit, pinned, onRelease, onRoute, onForecast, units, settings, onProbe, wind, pending }: PanelProps) {
  const flight = hit?.flight, minArrival = settings.minArrival;
  const [fraction, setFraction] = useState<number | null>(null);
  const low = useMemo(() => flight ? lowPoint(flight.path) : undefined, [flight]);
  const plot = useMemo(() => flight && profile(flight, low), [flight, low]);
  const alt = (m: number) => formatAltitude(m, units), dist = (m: number) => distanceText(m, units), clr = (m: number) => formatClearance(m, units);
  const probe = !pending && flight && fraction !== null ? profilePoint(flight, fraction, settings, wind) : null;
  const clearance = probe ? clr(probe.agl) + ' AGL' : '';
  useLayoutEffect(() => {
    onProbe(probe?.at ?? null, clearance);
  }, [onProbe, probe?.at, clearance]);
  useLayoutEffect(() => () => onProbe(null), [onProbe]);
  if (!hit) return null;
  const { groundM } = hit;
  const duration = flight ? Math.round(flight.loss / sinkMs(settings) / 60) : 0;
  const difference = (m: number) => (m < 0 ? '−' : '+') + clr(Math.abs(m));
  return <div class="glide-reading">
    {probe ? <div class="glide-row glide-probe-values">
      <b>{clearance}</b>
      <span>{dist(probe.distance)}</span>
      {probe.wind && <span>{icon('wind', 15)} {windText(probe.wind, units)}</span>}
      {tool('Exit profile', 'close', 11, () => setFraction(null))}
    </div> : <div class="glide-row">
      <button type="button" class="glide-value" aria-label="Arrival forecast" title="Arrival forecast" onClick={() => onForecast(hit.at)}>
        {flight ? 'Arrival' : hit.missing}
      </button>
      {flight && <span>{dist(flight.distance)} · {duration || '<1'} min</span>}
      {pinned && flight && onRoute && <button type="button" class="glide-plan" onClick={onRoute}>
        {icon('route-planner', 16)}Route
      </button>}
      {pinned && tool('Clear arrival', 'trash', 16, onRelease)}
    </div>}
    <div class="glide-section" aria-hidden={flight ? undefined : true}>
      {plot}
      {probe && <i style={{ '--glide-x': fraction! * 100 + '%' }} />}
      {flight && <input type="range" min="0" max="1000" value={(fraction ?? 1) * 1000} aria-label="Glide profile"
        aria-valuetext={probe ? dist(probe.distance) + ' · ' + clearance : dist(flight.distance)}
        onPointerMove={event => {
          if (event.pointerType !== 'mouse') return;
          const box = event.currentTarget.getBoundingClientRect();
          setFraction(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
        }}
        onInput={event => setFraction(event.currentTarget.valueAsNumber / 1000)}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setFraction(null); }}
        onBlur={() => setFraction(null)} />}
    </div>
    <div class="glide-row glide-caption">{probe ? <>
      <span>Ground <b>{alt(probe.ground)}</b></span>
      <b>{alt(probe.altitude)} MSL</b>
      <span>GS <b>{speed(probe.groundSpeed, units)}</b></span>
    </> : <>
      {flight && minArrival > 0 ? <span>Margin <b data-low={flight.arrival < minArrival ? '' : undefined}>{difference(flight.arrival - minArrival)}</b></span>
        : <span>Ground <b>{alt(groundM)}</b></span>}
      {low && flight ? <button type="button" class="glide-low" onClick={() => setFraction(low.distance / flight.distance)}>
        Low point <b>{clr(low.altitude - low.ground)} AGL</b>
      </button> : flight && <span>Arrival <b>{alt(groundM + flight.arrival)} MSL</b></span>}
    </>}</div>
  </div>;
}

const isStepAligned = (value: number, min: number, step: number): boolean =>
  Math.abs(Math.round((value - min) / step) * step - (value - min)) < 1e-6;

const roundGrid = (value: number): number => {
  const rounded = Math.round(value * 100) / 100;
  return rounded === 0 ? 0 : rounded;
};

function rangeControl(current: number, min: number, max: number, limit: number, step: number, wide: boolean): {
  readonly min: number;
  readonly max: number;
  readonly step: number | 'any';
} {
  const effectiveMin = Math.min(min, current);
  const effectiveMax = wide || current > max ? Math.max(limit, current) : max;
  const effectiveStep = isStepAligned(current, effectiveMin, step)
    ? step
    : isStepAligned(current, effectiveMin, 0.01)
      ? 0.01
      : 'any';
  return { min: effectiveMin, max: effectiveMax, step: effectiveStep };
}

function sliderValue(raw: number, current: number, min: number, max: number, step: number): number {
  if (isStepAligned(current, min, step)) return raw;
  const delta = raw - current;
  if (delta === 0) return current;
  const steps = (raw - min) / step;
  const snapped = Math.abs(delta) <= 0.011
    ? min + (delta > 0 ? Math.ceil(steps - 1e-6) : Math.floor(steps + 1e-6)) * step
    : min + Math.round(steps) * step;
  return roundGrid(Math.min(max, Math.max(min, snapped)));
}

export function GlidePanel(props: PanelProps) {
  const { settings, mode, at, wind, status, ground, units, area, judgement, onMode, onChange, onFit, on3D, onShare, onClose, onForecast, onRetry, returning, pending, hit } = props, minArrival = settings.minArrival;
  const [adjust, setAdjust] = useState(false);
  const expanded = useRef(new Set<keyof GlideSettings>());
  const start = ground === null ? null : ground + settings.extraM;
  const alt = (m: number | null) => formatAltitude(m, units);
  const airspeed = windSpeedUnitLabel(units) === 'km/h' && Math.round(settings.speedKmh * 100) % 100 !== 0
    ? `${Math.round(settings.speedKmh * 100) / 100} km/h`
    : speed(settings.speedKmh / KPH_PER_MPS, units);
  const sinkDigits = Math.round(settings.extraSinkMs * 100) % 10 !== 0 ? 2 : 1;
  const sliders: readonly [string, keyof GlideSettings, number, number, number, number, string, ('agl' | 'extra-sink')?][] = [
    ['Min arrival', 'minArrival', GLIDE_POLAR_RANGES[4][0], 750, GLIDE_POLAR_RANGES[4][1], 50, alt(minArrival)],
    ['Start AGL', 'extraM', GLIDE_POLAR_RANGES[2][0], 1500, GLIDE_POLAR_RANGES[2][1], 10, '+' + alt(settings.extraM), 'agl'],
    ['Glide ratio', 'ratio', GLIDE_POLAR_RANGES[0][0], 14, GLIDE_POLAR_RANGES[0][1], 0.5, settings.ratio + ':1'],
    ['Airspeed', 'speedKmh', GLIDE_POLAR_RANGES[1][0], 60, GLIDE_POLAR_RANGES[1][1], 1, airspeed],
    ['Extra sink', 'extraSinkMs', GLIDE_POLAR_RANGES[3][0], 1.5, GLIDE_POLAR_RANGES[3][1], 0.1, '+' + formatClimbRate(settings.extraSinkMs, units, sinkDigits), 'extra-sink']
  ];
  const noData = status?.startsWith('No ');
  const warning = 'Launch · ' + (judgement?.word ?? 'Unchecked');
  const updating = status && area ? status : pending ? 'Updating…' : null;
  return <section class="glide-panel glass map-panel" aria-label="Glide planner" tabIndex={-1} aria-busy={pending || (!!area && !!status && !noData)}>
    <div class="glide-row glide-head">
      {tool('Launch forecast', 'launch', 24, () => onForecast(at))}
      <strong>{at.name || (start !== null ? alt(start) + ' MSL' : at.lat.toFixed(4) + '°, ' + at.lon.toFixed(4) + '°')}</strong>
      {tool('Fit glide', 'fit', 18, onFit)}
      {on3D && tool('3D view', 'snowglobe', 18, on3D)}
      {onShare && tool('Share', 'share', 18, onShare)}
      {tool(returning ? 'Back to route' : 'Close glide', returning ? 'undo' : 'close', returning ? 19 : 12, onClose)}
    </div>
    <div class="glide-modes" role="group" aria-label="Glide mode">
      {(['Still air', 'Forecast'] as const).map(name =>
        <button key={name} type="button" aria-pressed={mode === name} onClick={() => onMode(name)}>{name}</button>)}
      {judgement?.mark !== null && <span role="img" data-mark={judgement?.mark} title={warning} aria-label={warning}>
        {judgement?.glyph ? icon(judgement.glyph, 20) : '?'}
      </span>}
    </div>
    <div class="glide-adjust">
      <button type="button" class="glide-row" aria-label="Wing settings" aria-expanded={adjust} onClick={() => setAdjust(!adjust)}>
        <b>Wing · {settings.ratio}:1{settings.extraSinkMs ? ' ↓' + formatClimbRate(settings.extraSinkMs, units, sinkDigits) : ''}</b>
        <span>{minArrival > 0 ? '≥ ' + alt(minArrival) : '+' + alt(settings.extraM)}</span>
        {updating ? <span role="status">{updating}</span> : wind ? <b class="glide-wind" title={alt(Math.max(10, settings.extraM)) + ' AGL'}>
          {icon('wind', 16)}{windText(wind, units)}</b> : <span>{airspeed}</span>}
        {icon(adjust ? 'minus' : 'plus', 13)}
      </button>
      {adjust && <>
        {sliders.map(([label, key, min, max, limit, step, value, term]) => {
          if (settings[key] > max) expanded.current.add(key);
          const control = rangeControl(settings[key], min, max, limit, step, expanded.current.has(key));
          return (
            <div key={key} class="glide-range"><span>{term ? <TermTip term={term}>{label}</TermTip> : label}</span>
              <input type="range" min={control.min} max={control.max} step={control.step} value={settings[key]} aria-label={label} aria-valuetext={value}
                onInput={event => onChange({ ...settings, [key]: sliderValue(event.currentTarget.valueAsNumber, settings[key], control.min, control.max, step) })} />
              <b>{value}</b>
            </div>
          );
        })}
        <div class="glide-row glide-details"><span>Launch {alt(start)} MSL</span>
          <span>Sink {formatClimbRate(sinkMs(settings), units, 2)}</span></div>
      </>}
    </div>
    {!area && (status || pending) && <div class="glide-status" role={status ? 'status' : undefined} aria-hidden={status ? undefined : 'true'}>{status}
      {noData && <button type="button" onClick={onRetry}>Retry</button>}
    </div>}
    {area && <>
      <div class="glide-key">
        <div class="glide-row">
          <b>Arrival AGL · {baseUnitSystem(units) === 'metric' ? 'm' : 'ft'}</b>
          <span>{area.missingWind && <b>Wind gap · </b>}{areaText(area.areaM2, units)}{area.limit && <span class="glide-limit"> · ±{distanceText(area.limit, units)}</span>}</span>
        </div>
        <div class="glide-ramp">
          <div style={{ '--glide-gradient': gradient }}>
            {hit?.flight && <i style={{ '--glide-x': arrivalPosition(hit.flight.arrival) }} />}
          </div>
          {heightTicks[baseUnitSystem(units)].map(({ label, left }) => <span key={label} style={{ '--glide-x': left }}>{label}</span>)}
        </div>
      </div>
      <Inspection {...props} />
    </>}
  </section>;
}
