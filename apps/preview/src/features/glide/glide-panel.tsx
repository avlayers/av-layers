import { formatAltitude, formatClimbRate, windFromComponents, type UnitSystem } from '@av/client';
import { baseUnits, compassPoint, displayedWindSpeed, windSpeedUnitLabel } from '@av/contracts/units';
import { useLayoutEffect, useMemo, useState } from 'preact/hooks';
import { readStored, writeStored } from '../../platform/storage';
import { distanceM } from '../map/mercator';
import { parseSite } from '../navigation/url-state';
import { spotKey } from '../sites/saved-places';
import { Glyph, type GlyphId } from '../../ui/glyphs';
import { TermTip } from '../../ui/term-tip';
import { distanceText } from '../../ui/distance';
import type { HourJudgement } from './glide-hours';
import { sinkMs } from './glide-model';
import { arrivalColour, arrivalPosition, formatClearance, gradient, heightTicks } from './glide-scale';
import { lowPoint, profilePoint, type footprint, type inspectGlide, type Launch, type Mode, type Settings, type GlideFlight, type Wind } from './glide-view';

interface PanelProps {
  at: Launch;
  ground: number | null;
  settings: Settings;
  mode: Mode;
  judgement?: HourJudgement;
  pinned: boolean;
  wind?: Wind | null;
  status: string | null;
  area?: ReturnType<typeof footprint>;
  units: UnitSystem;
  hit: ReturnType<typeof inspectGlide> | null;
  arrival?: Launch;
  onMode(mode: Mode): void;
  onChange(settings: Settings, target?: Launch): void;
  onRelease(): void;
  onFit(): void;
  onClose(): void;
  onRetry(): void;
  onRoute?: () => void;
  onForecast(at: Launch): void;
  onProbe(at: Launch | null, label?: string): void;
  returning: boolean;
  pending: boolean;
}

export const defaultWing = { ratio: 8, speedKmh: 36 };
const WING_KEY = 'av.wing.v1';
const ratioRange = [4, 14, 0.5] as const, speedRange = [20, 60, 1] as const;
const inRange = (value: number, min: number, max: number, step: number) => value >= min && value <= max && Number.isInteger(value / step);
function savedWing() {
  const text = readStored(WING_KEY);
  const [glide, speed, from, to] = (text ?? '').split(' ');
  const ratio = Number(glide), speedKmh = Number(speed);
  return inRange(ratio, ...ratioRange) && inRange(speedKmh, ...speedRange)
    ? { ratio, speedKmh, from, to: parseSite(to ?? null), text } : null;
}

const speed = (ms: number, units: UnitSystem) => displayedWindSpeed(ms, units) + ' ' + windSpeedUnitLabel(units);
function windText(wind: Wind, units: UnitSystem) {
  const flow = windFromComponents(wind.eastMs, wind.northMs);
  const direction = flow.directionDeg !== null && displayedWindSpeed(flow.speedMps!, units) ? compassPoint(flow.directionDeg, 16) + ' ' : '';
  return direction + speed(flow.speedMps!, units);
}
function areaText(m2: number, units: UnitSystem) {
  const imperial = baseUnits(units) === 'imperial', area = m2 / (imperial ? 1609.344 ** 2 : 1e6);
  return (area > 0 && area < 0.05 ? '<0.1' : area.toFixed(1)) + (imperial ? ' mi²' : ' km²');
}

function Legend({ area, units, hit }: Pick<PanelProps, 'area' | 'units' | 'hit'>) {
  if (!area) return null;
  return <div class="glide-key">
    <div class="glide-row">
      <b>Arrival AGL · {baseUnits(units) === 'metric' ? 'm' : 'ft'}</b>
      <span>{area.missingWind && <b>Wind gap · </b>}{areaText(area.areaM2, units)}{area.limit && <span class="glide-limit"> · ±{distanceText(area.limit, units)}</span>}</span>
    </div>
    <div class="glide-ramp">
      <div style={{ '--glide-gradient': gradient }}>
        {hit?.flight && <i style={{ '--glide-x': arrivalPosition(hit.flight.arrival) }} />}
      </div>
      {heightTicks[baseUnits(units)].map(({ label, left }) => <span key={label} style={{ '--glide-x': left }}>{label}</span>)}
    </div>
  </div>;
}

function Profile({ path, distance, low }: GlideFlight & { low: ReturnType<typeof lowPoint> }) {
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

const icon = (id: GlyphId, size: number) => <Glyph id={id} width={size} height={size} />;

function tool(title: string, id: GlyphId, size: number, onClick: () => void) {
  return <button type="button" title={title} aria-label={title} onClick={onClick}>{icon(id, size)}</button>;
}

function Inspection({ hit, pinned, onRelease, onRoute, onForecast, units, settings, onProbe, wind, pending }: PanelProps) {
  const flight = hit?.flight, minArrival = settings.minArrival ?? 0;
  const [fraction, setFraction] = useState<number | null>(null);
  const low = useMemo(() => flight ? lowPoint(flight.path) : undefined, [flight]);
  const plot = useMemo(() => flight && <Profile {...flight} low={low} />, [flight, low]);
  const probe = !pending && flight && fraction !== null ? profilePoint(flight, fraction, settings, wind) : null;
  const clearance = probe ? formatClearance(probe.agl, units) + ' AGL' : '';
  useLayoutEffect(() => {
    onProbe(probe?.at ?? null, clearance);
  }, [onProbe, probe?.at, clearance]);
  useLayoutEffect(() => () => onProbe(null), [onProbe]);
  if (!hit) return null;
  const { groundM } = hit;
  const arrival = flight && formatClearance(flight.arrival, units) + ' AGL';
  const duration = flight ? Math.round(flight.loss / sinkMs(settings) / 60) : 0;
  const difference = (m: number) => (m < 0 ? '−' : '+') + formatClearance(Math.abs(m), units);
  return <div class="glide-reading">
    {probe ? <div class="glide-row glide-probe-values">
      <b>{clearance}</b>
      <span>{distanceText(probe.distance, units)}</span>
      {probe.wind && <span>{icon('wind', 15)} {windText(probe.wind, units)}</span>}
      {tool('Exit profile', 'close', 11, () => setFraction(null))}
    </div> : <div class="glide-row">
      <button type="button" class="glide-value" aria-label="Arrival forecast" aria-description={arrival ?? hit.missing} onClick={() => onForecast(hit.at)}>
        {flight ? <b>Arrival<br />{arrival}</b> : hit.missing}
      </button>
      {flight && <span>{distanceText(flight.distance, units)} · {duration || '<1'} min</span>}
      {pinned && flight && onRoute && <button type="button" class="glide-plan" onClick={onRoute}>
        {icon('route-planner', 16)}Route
      </button>}
      {pinned && tool('Clear arrival', 'trash', 16, onRelease)}
    </div>}
    {flight ? <div class="glide-section">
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
    </div> : <div class="glide-section" data-empty="" aria-hidden="true" />}
    {probe ? <div class="glide-row glide-caption">
      <span>Ground <b>{formatAltitude(probe.ground, units)}</b></span>
      <b>{formatAltitude(probe.altitude, units)} MSL</b>
      <span>GS <b>{speed(probe.groundSpeed, units)}</b></span>
    </div> : <div class="glide-row glide-caption">
      {flight && minArrival > 0 ? <span>Margin <b data-low={flight.arrival < minArrival ? '' : undefined}>{difference(flight.arrival - minArrival)}</b></span>
        : <span>Ground <b>{formatAltitude(groundM, units)}</b></span>}
      {low && flight ? <button type="button" class="glide-low" onClick={() => setFraction(low.distance / flight.distance)}>
        Low · {distanceText(low.distance, units)} · <b>{formatClearance(low.altitude - low.ground, units)} AGL</b>
      </button> : flight && <span>Arrival <b>{formatAltitude(groundM + flight.arrival, units)} MSL</b></span>}
    </div>}
  </div>;
}

export function GlidePanel(props: PanelProps) {
  const { settings, mode, at, wind, status, ground, units, area, judgement } = props, minArrival = settings.minArrival ?? 0;
  const [adjust, setAdjust] = useState(false);
  const [wing, setWing] = useState(savedWing);
  const [failed, setFailed] = useState(false);
  const pin = props.returning ? undefined : props.arrival;
  const target = wing && !props.returning && !props.pinned && wing.from === spotKey(at) ? wing.to : null;
  const recall = wing && (target || wing.ratio !== settings.ratio || wing.speedKmh !== settings.speedKmh);
  const activeWing = settings.ratio + ' ' + settings.speedKmh + (adjust && pin ? ' ' + spotKey(at) + ' ' + pin.lat + ',' + pin.lon : '');
  const saved = wing?.text === activeWing;
  function save() {
    const text = saved ? null : activeWing;
    writeStored(WING_KEY, text);
    const next = savedWing();
    setFailed((next?.text ?? null) !== text);
    setWing(next);
  }
  const start = ground === null ? null : ground + settings.extraM;
  const range = (label: string, key: keyof Settings, min: number, max: number, step: number, value: string, term?: 'agl' | 'extra-sink') =>
    <div class="glide-range"><span>{term ? <TermTip term={term}>{label}</TermTip> : label}</span>
      <input type="range" min={min} max={max} step={step} value={settings[key] ?? 0} aria-label={label} aria-valuetext={value}
        onInput={event => props.onChange({ ...settings, [key]: event.currentTarget.valueAsNumber })} />
      <b>{value}</b>
    </div>;
  const airspeed = speed(settings.speedKmh / 3.6, units);
  const warning = 'Launch · ' + (judgement?.word ?? 'Unchecked');
  const updating = status && area ? status : props.pending ? 'Updating…' : null;
  return <section class="glide-panel glass" aria-label="Glide planner" tabIndex={-1} aria-busy={props.pending || (!!area && !!status && !status.startsWith('No '))}>
    <div class="glide-row glide-head">
      {tool('Launch forecast', 'launch', 24, () => props.onForecast(at))}
      <strong>{at.name || (start !== null ? formatAltitude(start, units) + ' MSL' : at.lat.toFixed(4) + '°, ' + at.lon.toFixed(4) + '°')}</strong>
      {tool('Fit glide', 'fit', 18, props.onFit)}
      {props.returning ? tool('Back to route', 'undo', 19, props.onClose) : tool('Close glide', 'close', 12, props.onClose)}
    </div>
    <div class="glide-modes" role="group" aria-label="Glide mode">
      {(['Still air', 'Forecast'] as const).map(name =>
        <button key={name} type="button" aria-pressed={mode === name} onClick={() => props.onMode(name)}>{name}</button>)}
      {judgement?.mark !== null && <span role="img" data-mark={judgement?.mark} title={warning} aria-label={warning}>
        {judgement?.glyph ? icon(judgement.glyph, 20) : '?'}
      </span>}
    </div>
    <div class="glide-adjust">
      <button type="button" class="glide-row" aria-label="Wing settings" aria-expanded={adjust} onClick={() => setAdjust(!adjust)}>
        <b>Wing · {settings.ratio}:1{settings.extraSinkMs ? ' ↓' + formatClimbRate(settings.extraSinkMs, units) : ''}</b>
        <span>{minArrival > 0 ? '≥ ' + formatAltitude(minArrival, units) : '+' + formatAltitude(settings.extraM, units)}</span>
        {updating ? <span role="status">{updating}</span> : wind ? <b class="glide-wind" title={formatAltitude(Math.max(10, settings.extraM), units) + ' AGL'}>
          {icon('wind', 16)}{windText(wind, units)}</b> : <span>{airspeed}</span>}
        {icon(adjust ? 'minus' : 'plus', 13)}
      </button>
    </div>
    {(adjust || recall) && <div class="glide-modes">
      <button type="button" onClick={() => props.onChange({ ...settings, ...defaultWing })}>Default</button>
      {recall && <button type="button" class="glide-recall" onClick={() => {
        props.onChange({ ...settings, ratio: wing.ratio, speedKmh: wing.speedKmh }, target ?? undefined);
        setAdjust(false);
      }}>Recall · {wing.ratio}:1 · {speed(wing.speedKmh / 3.6, units)}
        {target && ' · Pin ' + distanceText(distanceM(at, target), units)}</button>}
      {adjust && <button type="button" onClick={save}>{failed ? 'Retry' : saved ? 'Forget' : pin ? 'Save + pin' : 'Save wing'}</button>}
    </div>}
    {adjust && <div class="glide-adjust">
      {range('Min arrival', 'minArrival', 0, 750, 50, formatAltitude(minArrival, units))}
      {range('Start AGL', 'extraM', 0, 1500, 10, '+' + formatAltitude(settings.extraM, units), 'agl')}
      {range('Glide ratio', 'ratio', ...ratioRange, settings.ratio + ':1')}
      {range('Airspeed', 'speedKmh', ...speedRange, airspeed)}
      {range('Extra sink', 'extraSinkMs', 0, 1.5, 0.1, '+' + formatClimbRate(settings.extraSinkMs ?? 0, units), 'extra-sink')}
      <div class="glide-row glide-details"><span>Launch {formatAltitude(start, units)} MSL</span>
        <span>Sink {formatClimbRate(sinkMs(settings), units, 2)}</span></div>
    </div>}
    {!area && (status || props.pending) && <div class="glide-status" role={status ? 'status' : undefined} aria-hidden={status ? undefined : 'true'}>{status}
      {status?.startsWith('No ') && <button type="button" onClick={props.onRetry}>Retry</button>}
    </div>}
    <Legend area={area} units={units} hit={props.hit} />
    {area && <Inspection {...props} />}
  </section>;
}
