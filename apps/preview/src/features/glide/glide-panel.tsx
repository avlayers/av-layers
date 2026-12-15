import { formatAltitude, formatClimbRate, windFromComponents, type UnitSystem } from '@av/client';
import { compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { Glyph } from '../../ui/glyphs';
import { distanceText } from '../route/route-model';
import { sinkMs } from './glide-model';
import { arrivalColour, arrivalPosition, formatClearance, gradient, heightTicks } from './glide-scale';
import { changes, examples, lowPoint, profilePoint, type footprint, type inspectGlide, type Launch, type Mode, type Settings, type trace, type Wind } from './glide-view';

interface PanelProps {
  at: Launch;
  ground: number | null;
  settings: Settings;
  minArrival: number;
  mode: Mode;
  pinned: boolean;
  wind?: Wind | null;
  status: string | null;
  area?: ReturnType<typeof footprint>;
  units: UnitSystem;
  hit: ReturnType<typeof inspectGlide> | null;
  onMode(mode: Mode): void;
  onChange(settings: Settings): void;
  onMinimum(value: number): void;
  onRelease(): void;
  onFit(): void;
  onClose(): void;
  onRetry(): void;
  onRoute?: () => void;
  onForecast(at: Launch): void;
  onProbe(at: Launch | null, label?: string): void;
  returning: boolean;
  pending: boolean;
  onExample(index: number): void;
}

const speed = (ms: number, units: UnitSystem) => displayedWindSpeed(ms, units) + ' ' + windSpeedUnitLabel(units);
function windText(wind: Wind, units: UnitSystem) {
  const flow = windFromComponents(wind.eastMs, wind.northMs);
  const direction = flow.directionDeg !== null && displayedWindSpeed(flow.speedMps!, units) ? compassPoint(flow.directionDeg, 16) + ' ' : '';
  return direction + speed(flow.speedMps!, units);
}
const areaText = (m2: number, units: UnitSystem) => units === 'imperial' ? (m2 / 1609.344 ** 2).toFixed(1) + ' mi²' : (m2 / 1e6).toFixed(1) + ' km²';

function Legend({ area, mode, units, hit }: Pick<PanelProps, 'area' | 'mode' | 'units' | 'hit'>) {
  if (!area) return null;
  if (mode === 'Compare') return <div class="glide-changes">
    {changes.map(({ label, colour }, i) => <div key={label}>
      <span><i style={{ '--swatch-bg': colour }} />{label}</span>
      <b>{areaText(area.areas[i]!, units)}</b>
    </div>)}
  </div>;
  return <div class="glide-key">
    <div class="glide-row"><b>Arrival AGL · {units === 'metric' ? 'm' : 'ft'}</b><span>{areaText(area.areas[2]!, units)}</span></div>
    <div class="glide-ramp">
      <div style={{ '--glide-gradient': gradient }}>
        {hit?.flight && <i style={{ '--glide-x': arrivalPosition(hit.flight.arrival) }} />}
      </div>
      {heightTicks[units].map(({ label, left }) => <span key={label} style={{ '--glide-x': left }}>{label}</span>)}
    </div>
  </div>;
}

function Profile({ path, distance, low }: NonNullable<ReturnType<typeof trace>> & { low: ReturnType<typeof lowPoint> }) {
  const floor = Math.min(...path.map(p => p.ground)), span = Math.max(1, path[0]!.altitude - floor);
  const y = (m: number) => 60 - (m - floor) / span * 54;
  const points = (key: 'ground' | 'altitude') => path.map(p => (p.distance / distance * 300).toFixed(1) + ',' + y(p[key]).toFixed(1)).join(' ');
  return <svg class="glide-profile" viewBox="0 0 300 66" role="img" aria-label="Glide above terrain" preserveAspectRatio="none">
    <path class="glide-grid" d="M0 20H300M0 40H300M0 60H300" />
    <polygon class="glide-ground" points={'0,66 ' + points('ground') + ' 300,66'} />
    <polyline class="glide-track" points={points('altitude')} />
    {low && <circle cx={low.distance / distance * 300} cy={y(low.altitude)} r="4" fill={arrivalColour(low.altitude - low.ground)} stroke="var(--av-halo)" />}
    <line class="glide-drop" x1="299" x2="299" y1={y(path.at(-1)!.altitude)} y2={y(path.at(-1)!.ground)} />
  </svg>;
}

function Inspection({ hit, mode, pinned, onRelease, onRoute, onForecast, units, settings, minArrival, onProbe, wind, pending }: PanelProps) {
  const flight = hit?.flight;
  const [fraction, setFraction] = useState<number | null>(null);
  const low = useMemo(() => flight ? lowPoint(flight.path) : undefined, [flight]);
  const plot = useMemo(() => flight && <Profile {...flight} low={low} />, [flight, low]);
  const probe = !pending && flight && fraction !== null ? profilePoint(flight, fraction, settings, wind) : null;
  const clearance = probe ? formatClearance(probe.agl, units) + ' AGL' : '';
  useLayoutEffect(() => {
    onProbe(probe?.at ?? null, clearance);
  }, [onProbe, probe?.at, clearance]);
  useLayoutEffect(() => () => onProbe(null), [onProbe]);
  if (!hit) return <div class="glide-empty"><Glyph id="aim" width={20} height={20} />Pick arrival</div>;
  const { groundM, stillM } = hit;
  const duration = flight ? Math.round(flight.loss / sinkMs(settings) / 60) : 0;
  const difference = (m: number) => (m < 0 ? '−' : '+') + formatClearance(Math.abs(m), units);
  return <div class="glide-reading">
    {probe ? <div class="glide-row glide-probe-values">
      <b>{clearance}</b>
      <span>{distanceText(probe.distance, units)}</span>
      {probe.wind && <span><Glyph id="wind" width={15} height={15} /> {windText(probe.wind, units)}</span>}
      <button type="button" aria-label="Exit profile" onClick={() => setFraction(null)}><Glyph id="close" width={11} height={11} /></button>
    </div> : <div class="glide-row">
      <button type="button" class="glide-value" aria-label="Arrival forecast" title="Arrival forecast" onClick={() => onForecast(hit.at)}
        data-low={flight && flight.arrival < minArrival ? '' : undefined}>
        {flight ? formatClearance(flight.arrival, units) : hit.missing}{flight && <small>AGL</small>}
      </button>
      {flight && <span>{distanceText(flight.distance, units)} · {duration || '<1'} min</span>}
      {pinned && flight && onRoute && <button type="button" class="glide-plan" onClick={onRoute}>
        <Glyph id="route-planner" width={16} height={16} />Route
      </button>}
      {pinned && <button type="button" aria-label="Clear arrival" title="Clear arrival" onClick={onRelease}><Glyph id="trash" width={16} height={16} /></button>}
    </div>}
    {flight && <div class="glide-section">
      {plot}
      {probe && <i style={{ '--glide-x': fraction! * 100 + '%' }} />}
      <input type="range" min="0" max="1000" value={(fraction ?? 1) * 1000} aria-label="Glide profile"
        aria-valuetext={probe ? distanceText(probe.distance, units) + ' · ' + clearance : distanceText(flight.distance, units)}
        onPointerMove={event => {
          if (event.pointerType !== 'mouse') return;
          const box = event.currentTarget.getBoundingClientRect();
          setFraction(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
        }}
        onInput={event => setFraction(event.currentTarget.valueAsNumber / 1000)}
        onPointerLeave={event => { if (event.pointerType === 'mouse') setFraction(null); }}
        onBlur={() => setFraction(null)} />
    </div>}
    {probe ? <div class="glide-row glide-caption">
      <span>Ground <b>{formatAltitude(probe.ground, units)}</b></span>
      <b>{formatAltitude(probe.altitude, units)} MSL</b>
      <span>GS <b>{speed(probe.groundSpeed, units)}</b></span>
    </div> : <div class="glide-row glide-caption">
      {flight && minArrival > 0 ? <span>Margin <b data-low={flight.arrival < minArrival ? '' : undefined}>{difference(flight.arrival - minArrival)}</b></span>
        : <span>Ground <b>{formatAltitude(groundM, units)}</b></span>}
      {low && flight && mode !== 'Compare' ? <button type="button" class="glide-low" onClick={() => setFraction(low.distance / flight.distance)}>
        Low point <b>{formatClearance(low.altitude - low.ground, units)} AGL</b>
      </button> : mode === 'Compare' ? <span>Still air <b>{formatAltitude(stillM ?? null, units)}</b>
        {flight && stillM != null && <> · Wind <b>{difference(flight.arrival - stillM)}</b></>}</span>
        : flight && <span>Arrival <b>{formatAltitude(groundM + flight.arrival, units)} MSL</b></span>}
    </div>}
  </div>;
}

export function GlidePanel(props: PanelProps) {
  const { settings, mode, at, wind, status, ground, units, area } = props;
  const [adjust, setAdjust] = useState(false);
  const preset = examples.findIndex(example => example.lat === at.lat && example.lon === at.lon);
  const start = ground === null ? null : ground + settings.extraM;
  const range = (label: string, key: keyof Settings | 'minimum', min: number, max: number, step: number, value: string) =>
    <label class="glide-range"><span>{label}</span>
      <input type="range" min={min} max={max} step={step} value={key === 'minimum' ? props.minArrival : settings[key]} aria-label={label} aria-valuetext={value}
        onInput={event => key === 'minimum' ? props.onMinimum(event.currentTarget.valueAsNumber) : props.onChange({ ...settings, [key]: event.currentTarget.valueAsNumber })} />
      <b>{value}</b>
    </label>;
  const airspeed = speed(settings.speedKmh / 3.6, units);
  const windLabel = wind && windText(wind, units);
  return <section class="glide-panel glass" aria-label="Glide planner" tabIndex={-1} aria-busy={props.pending}>
    <div class="glide-row glide-head">
      <button type="button" aria-label="Launch forecast" title="Launch forecast" onClick={() => props.onForecast(at)}><Glyph id="launch" width={24} height={24} /></button>
      <select aria-label="Launch" value={preset} onChange={event => props.onExample(Number(event.currentTarget.value))}>
        {preset < 0 && <option value={-1} disabled>{at.name || at.lat.toFixed(3) + '°, ' + at.lon.toFixed(3) + '°'}</option>}
        {examples.map((example, i) => <option key={example.name} value={i}>{example.name}</option>)}
      </select>
      <button type="button" aria-label="Fit glide" title="Fit glide" onClick={props.onFit}><Glyph id="fit" width={18} height={18} /></button>
      <button type="button" aria-label={props.returning ? 'Back to route' : 'Close glide'} title={props.returning ? 'Back to route' : 'Close glide'} onClick={props.onClose}>
        {props.returning ? <Glyph id="undo" width={19} height={19} /> : <Glyph id="close" width={12} height={12} />}
      </button>
    </div>
    <div class="glide-modes" role="group" aria-label="Glide mode">
      {(['Still air', 'Forecast', 'Compare'] as const).map(name =>
        <button key={name} type="button" aria-pressed={mode === name} onClick={() => props.onMode(name)}>{name}</button>)}
    </div>
    <div class="glide-adjust">
      <button type="button" class="glide-row" aria-label="Wing settings" aria-expanded={adjust} onClick={() => setAdjust(!adjust)}>
        <b>Wing · {settings.ratio}:1{settings.extraSinkMs ? ' ↓' + formatClimbRate(settings.extraSinkMs, units) : ''}</b>
        <span>{props.minArrival > 0 ? '≥ ' + formatAltitude(props.minArrival, units) : '+' + formatAltitude(settings.extraM, units)}</span>
        {props.pending ? <span role="status">Updating…</span> : windLabel ? <b class="glide-wind" title={formatAltitude(Math.max(10, settings.extraM), units) + ' AGL'}>
          <Glyph id="wind" width={16} height={16} />{windLabel}</b> : <span>{airspeed}</span>}
        <Glyph id={adjust ? 'minus' : 'plus'} width={13} height={13} />
      </button>
      {adjust && <>
        {range('Min arrival', 'minimum', 0, 750, 50, formatAltitude(props.minArrival, units))}
        {range('Start AGL', 'extraM', 0, 1500, 10, '+' + formatAltitude(settings.extraM, units))}
        {range('Glide ratio', 'ratio', 4, 14, 0.5, settings.ratio + ':1')}
        {range('Airspeed', 'speedKmh', 20, 60, 1, airspeed)}
        {range('Extra sink', 'extraSinkMs', 0, 1.5, 0.1, '+' + formatClimbRate(settings.extraSinkMs ?? 0, units))}
        <div class="glide-row glide-details"><span>Launch {formatAltitude(start, units)} MSL</span>
          <span>Sink {formatClimbRate(sinkMs(settings), units, 2)}</span></div>
      </>}
    </div>
    {status && <div class="glide-status" role="status">{status}
      {status.startsWith('No ') && <button type="button" onClick={props.onRetry}>Retry</button>}
    </div>}
    <Legend area={area} units={units} mode={mode} hit={props.hit} />
    {area?.limit && <div class="glide-limit">Map limit · ±{distanceText(area.limit, units)}</div>}
    {area && <Inspection {...props} />}
  </section>;
}
