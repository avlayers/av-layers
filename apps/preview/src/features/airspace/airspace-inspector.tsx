import type { GeoPoint, UnitSystem } from '@av/client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { register } from '../../app/dismiss-stack';
import { themeOption, type MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import type { groundAlong } from '../route/route-ground';
import type { airspaceSlice, AirspaceSliceData, SliceShelf } from './airspace-query';
import {
  altitudeTicks, azimuthAxisLabels, defaultAirspaceScale, formatLateralDist, formatShelfStrip,
  normalizeAzimuth, SCALE_PRESETS, scaleCeilingM, terrainMaxM, type AirspaceScaleId
} from './airspace-inspector-model';
import './airspace-inspector.css';

export interface AirspaceInspectorProps {
  readonly at: GeoPoint;
  readonly title: string;
  readonly elevationM: number | null;
  readonly liftMslM: number | null;
  readonly cloudBase: boolean;
  readonly dryTopMslM?: number;
  readonly noLift?: boolean;
  readonly windFromDeg?: number | null;
  readonly levels?: readonly { readonly pressureHpa: number | null; readonly heightM: number | null }[];
  readonly units: UnitSystem;
  readonly theme: MapTheme;
  readonly onClose: () => void;
  readonly loadSlice?: typeof airspaceSlice;
  readonly loadGround?: typeof groundAlong;
}

const W = 420, H = 208, L = 38, R = 408, T = 12, B = 184, PW = R - L, PH = B - T;
const RADIUS_M = 20_000, SAMPLES = 161;
const shelfKey = (s: SliceShelf) => `${s.id}:${Math.round(s.fromM)}`;

function samplePoints(lat: number, lon: number, azDeg: number) {
  const rad = azDeg * Math.PI / 180, sin = Math.sin(rad), cos = Math.cos(rad);
  const cosLat = Math.max(0.05, Math.cos(lat * Math.PI / 180));
  return Array.from({ length: SAMPLES }, (_, i) => {
    const offsetM = -RADIUS_M + (2 * RADIUS_M * i) / (SAMPLES - 1);
    return { lat: lat + (offsetM * cos) / 111_195, lon: lon + (offsetM * sin) / (111_195 * cosLat), offsetM };
  });
}

function shelfPaint(kind: SliceShelf['kind'], ctl: string, nogo: string, sel: boolean) {
  if (kind === 'nogo') return { c: nogo, op: sel ? 0.34 : 0.18, d: undefined, w: sel ? 2 : 1.2 };
  if (kind === 'danger') return { c: nogo, op: sel ? 0.28 : 0.11, d: '4 2', w: sel ? 2 : 1.2 };
  if (kind === 'ctl') return { c: ctl, op: sel ? 0.30 : 0.14, d: undefined, w: sel ? 2 : 1.2 };
  if (kind === 'radio') return { c: ctl, op: sel ? 0.22 : 0.08, d: '4 2', w: sel ? 1.8 : 1.1 };
  return { c: 'var(--av-text-muted)', op: sel ? 0.18 : 0.06, d: '2 2', w: sel ? 1.5 : 0.9 };
}

/** Orthographic rotatable directional airspace cross-section + mini top-down compass ring. */
export function AirspaceInspector({
  at, title, elevationM, liftMslM, cloudBase, dryTopMslM, noLift, windFromDeg, levels, units, theme, onClose,
  loadSlice, loadGround
}: AirspaceInspectorProps) {
  const dialogRef = useRef<HTMLElement>(null), closeRef = useRef<HTMLButtonElement>(null);
  const [scale, setScale] = useState<AirspaceScaleId>(() => defaultAirspaceScale(elevationM));
  const [scalePinned, setScalePinned] = useState(false);
  const [azimuth, setAzimuth] = useState(90);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [slice, setSlice] = useState<AirspaceSliceData | null>(null);
  const [ground, setGround] = useState<Float32Array | null>(null);

  useLayoutEffect(() => {
    const el = dialogRef.current;
    closeRef.current?.focus();
    return el ? register(el, onClose) : undefined;
  }, [onClose]);

  useEffect(() => {
    setScale(defaultAirspaceScale(elevationM));
    setScalePinned(false);
    setSelectedKey(null);
  }, [at.lat, at.lon, elevationM]);

  useEffect(() => {
    const ac = new AbortController();
    let active = true;
    const pts = samplePoints(at.lat, at.lon, azimuth);
    const readGround = loadGround ? loadGround(pts, ac.signal) : import('../route/route-ground').then(m => m.groundAlong(pts, ac.signal));
    void readGround.catch(() => new Float32Array(pts.length).fill(NaN)).then(async groundM => {
      if (!active) return;
      setGround(groundM);
      const maxM = terrainMaxM(groundM, elevationM);
      if (!scalePinned && maxM !== null && defaultAirspaceScale(maxM) === 'fl250') setScale('fl250');
      const readSlice = loadSlice ?? (await import('./airspace-query')).airspaceSlice;
      const next = await readSlice({ lat: at.lat, lon: at.lon, azimuthDeg: azimuth, radiusM: RADIUS_M, groundM, levels });
      if (active) setSlice(next);
    });
    return () => { active = false; ac.abort(); };
  }, [at.lat, at.lon, azimuth, levels, elevationM, scalePinned, loadGround, loadSlice]);

  const ceilingM = scaleCeilingM(scale), radiusM = slice?.radiusM ?? RADIUS_M;
  const { airspaceControl, airspaceNoGo } = themeOption(theme).basemap;
  const ticks = useMemo(() => altitudeTicks(scale, units), [scale, units]);
  const axis = azimuthAxisLabels(azimuth);
  const xOf = (m: number) => L + ((m + radiusM) / (2 * radiusM)) * PW;
  const yOf = (m: number) => B - (Math.max(0, Math.min(ceilingM, m)) / ceilingM) * PH;

  const terrainPath = useMemo(() => {
    if (!ground?.length) return '';
    const fb = elevationM ?? 0, n = ground.length;
    const p = [`M${L} ${B}`];
    for (let i = 0; i < n; i++) {
      const m = Number.isFinite(ground[i]!) ? ground[i]! : fb;
      p.push(`L${(L + (n > 1 ? (i / (n - 1)) * PW : 0)).toFixed(1)} ${(B - (Math.max(0, Math.min(ceilingM, m)) / ceilingM) * PH).toFixed(1)}`);
    }
    return `${p.join(' ')} L${R} ${B}Z`;
  }, [ground, elevationM, ceilingM]);

  const visibleShelves = useMemo(() => (slice?.shelves ?? []).filter(s => (s.floorM ?? 0) < ceilingM), [slice, ceilingM]);
  const selectedShelf = useMemo(() => (selectedKey ? visibleShelves.find(s => shelfKey(s) === selectedKey) ?? null : null), [selectedKey, visibleShelves]);

  const dragCompass = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    if (dx * dx + dy * dy >= 4) setAzimuth(normalizeAzimuth(Math.atan2(dx, -dy) * 180 / Math.PI));
  };

  const windAz = windFromDeg != null && Number.isFinite(windFromDeg) ? normalizeAzimuth(windFromDeg) : null;
  const azRad = azimuth * Math.PI / 180, axX = Math.sin(azRad) * 17, axY = -Math.cos(azRad) * 17;
  const cx = xOf(0);
  const stripText = selectedShelf ? formatShelfStrip(selectedShelf, units)
    : slice?.tileFailed ? 'Airspace unavailable'
    : slice ? `${slice.shelves.length} ${slice.shelves.length === 1 ? 'zone' : 'zones'} · ${formatLateralDist(radiusM, units)}`
    : 'Loading…';

  return (
    <section ref={dialogRef} id="airspace-inspector" class="airspace-inspector" role="dialog" aria-label={`Airspace, ${title}`} onClick={e => e.stopPropagation()}>
      <header class="as-row">
        <span class="point-summary-place" title={title}>{title}</span>
        <div class="model-compare-modes" role="group" aria-label="Altitude scale">
          {SCALE_PRESETS.map(p => (
            <button key={p.id} type="button" class="model-compare-mode airspace-scale-pill" aria-pressed={scale === p.id ? 'true' : 'false'}
              onClick={() => { setScale(p.id); setScalePinned(true); }}>{p.label}</button>
          ))}
        </div>
        <button ref={closeRef} type="button" class="point-close" aria-label="Close airspace" onClick={onClose}><Glyph id="close" width={12} height={12} /></button>
      </header>

      <div class="as-row as-stage">
        <svg class="as-svg" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={`Airspace cross-section ${axis.left} to ${axis.right}`} onClick={() => setSelectedKey(null)}>
          {ticks.map(t => <line key={t.m} stroke="var(--av-border-subtle)" stroke-width="0.8" x1={L} y1={yOf(t.m)} x2={R} y2={yOf(t.m)} />)}
          <line stroke="var(--av-text-muted)" stroke-width="1" stroke-dasharray="3 3" opacity="0.65" x1={cx} y1={T} x2={cx} y2={B} />
          {visibleShelves.map(s => {
            const key = shelfKey(s), sel = selectedShelf !== null && key === shelfKey(selectedShelf);
            const pt = shelfPaint(s.kind, airspaceControl, airspaceNoGo, sel);
            const x1 = xOf(s.fromM), x2 = xOf(s.toM), y1 = yOf(Math.min(ceilingM, s.ceilingM ?? ceilingM)), y2 = yOf(Math.max(0, s.floorM ?? 0));
            return (
              <rect key={key} class="airspace-shelf" data-shelf-id={s.id} data-kind={s.kind}
                data-selected={sel ? '' : undefined} data-dim={selectedShelf && !sel ? '' : undefined}
                x={x1} y={y1} width={Math.max(3, x2 - x1)} height={Math.max(3, y2 - y1)}
                fill={pt.c} fill-opacity={pt.op} stroke={pt.c} stroke-width={pt.w} stroke-dasharray={pt.d}
                tabIndex={0} role="button" aria-label={formatShelfStrip(s, units)} aria-pressed={sel ? 'true' : 'false'}
                onClick={e => { e.stopPropagation(); setSelectedKey(sel ? null : key); }}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setSelectedKey(sel ? null : key); } }} />
            );
          })}
          {terrainPath ? <path class="airspace-terrain" fill="color-mix(in srgb, var(--av-text-muted) 26%, transparent)" stroke="var(--av-text-muted)" stroke-width="1.2" d={terrainPath} /> : null}
          {elevationM !== null && Number.isFinite(elevationM) && elevationM <= ceilingM ? (
            <polygon class="airspace-launch-mark" fill="var(--av-marker)" stroke="var(--av-surface)" stroke-width="1"
              points={`${cx},${yOf(elevationM) - 5} ${cx - 4},${yOf(elevationM) + 2} ${cx + 4},${yOf(elevationM) + 2}`} />
          ) : null}
          {!noLift && liftMslM !== null && Number.isFinite(liftMslM) && liftMslM <= ceilingM ? (
            <line class={cloudBase ? 'airspace-cloud-line' : 'airspace-lift-line'} stroke={cloudBase ? 'var(--av-accent)' : 'var(--av-text-warn)'}
              stroke-width={cloudBase ? '1.6' : '1.5'} stroke-dasharray={cloudBase ? undefined : '4 2'} x1={cx - 24} y1={yOf(liftMslM)} x2={cx + 24} y2={yOf(liftMslM)} />
          ) : null}
          {!noLift && cloudBase && dryTopMslM !== undefined && Number.isFinite(dryTopMslM) && dryTopMslM > (liftMslM ?? 0) && dryTopMslM <= ceilingM ? (
            <line class="airspace-lift-line" stroke="var(--av-text-warn)" stroke-width="1.5" stroke-dasharray="4 2" x1={cx - 16} y1={yOf(dryTopMslM)} x2={cx + 16} y2={yOf(dryTopMslM)} />
          ) : null}
          <g fill="var(--av-text-muted)" font-size="9" font-weight="600">
            {ticks.map(t => <text key={t.m} x={L - 4} y={yOf(t.m) + 3} text-anchor="end">{t.label}</text>)}
            {!noLift && liftMslM !== null && Number.isFinite(liftMslM) && liftMslM <= ceilingM ? (
              <text x={cx + 27} y={yOf(liftMslM) + 3}>{cloudBase ? 'CB' : 'TOL'}</text>
            ) : null}
            {[-radiusM, -radiusM / 2, 0, radiusM / 2, radiusM].map(m => (
              <text key={m} x={xOf(m)} y={H - 4} text-anchor="middle">{m === 0 ? '0' : `${m > 0 ? '+' : '−'}${formatLateralDist(Math.abs(m), units)}`}</text>
            ))}
            <text x={L + 2} y={T + 9}>{axis.left}</text>
            <text x={R - 2} y={T + 9} text-anchor="end">{axis.right}</text>
          </g>
        </svg>

        <div class="as-col">
          <svg class="as-ring" width="72" height="72" viewBox="-24 -24 48 48" role="slider" tabIndex={0} aria-label="Slice azimuth" aria-valuemin={0} aria-valuemax={359} aria-valuenow={azimuth}
            aria-valuetext={`${axis.label} ${axis.left}–${axis.right}`}
            onPointerDown={e => { e.currentTarget.setPointerCapture?.(e.pointerId); dragCompass(e); }}
            onPointerMove={e => { if (e.currentTarget.hasPointerCapture?.(e.pointerId)) dragCompass(e); }}
            onKeyDown={e => { if (e.key === 'ArrowRight' || e.key === 'ArrowLeft') { e.preventDefault(); setAzimuth(a => normalizeAzimuth(a + (e.key === 'ArrowRight' ? 15 : -15))); } }}>
            <defs><clipPath id="airspace-compass-clip"><circle cx="0" cy="0" r="17.5" /></clipPath></defs>
            <circle fill="var(--av-surface-subtle)" stroke="var(--av-border)" stroke-width="1" cx="0" cy="0" r="18" />
            <g clip-path="url(#airspace-compass-clip)">
              {slice?.footprints.map(poly => {
                const c = poly.kind === 'nogo' || poly.kind === 'danger' ? airspaceNoGo : poly.kind === 'notice' ? 'var(--av-text-muted)' : airspaceControl;
                const d = poly.rings.map(ring => ring.map(([ex, ny], i) => `${i ? 'L' : 'M'}${((ex / (radiusM / 1000)) * 17.5).toFixed(1)} ${((-ny / (radiusM / 1000)) * 17.5).toFixed(1)}`).join(' ') + 'Z').join(' ');
                return <path key={poly.id} d={d} fill={c} fill-opacity="0.16" stroke={c} stroke-width="0.6" />;
              })}
            </g>
            <line stroke="var(--av-accent)" stroke-width="1.4" x1={-axX} y1={-axY} x2={axX} y2={axY} />
            <circle cx={axX} cy={axY} r="2" fill="var(--av-accent)" />
            <circle cx="0" cy="0" r="1.6" fill="var(--av-marker)" />
            <g fill="var(--av-text-muted)" font-size="5.5" font-weight="750" text-anchor="middle" dominant-baseline="central">
              <text x="0" y="-20.6">N</text><text x="20.6" y="0">E</text><text x="0" y="20.6">S</text><text x="-20.6" y="0">W</text>
            </g>
          </svg>
          <span class="airspace-compass-deg">{axis.label}</span>
          <div class="as-row as-snaps" role="group" aria-label="Azimuth presets">
            <button type="button" class="model-compare-mode airspace-snap" aria-pressed={azimuth === 0 || azimuth === 180 ? 'true' : 'false'} onClick={() => setAzimuth(0)}>N–S</button>
            <button type="button" class="model-compare-mode airspace-snap" aria-pressed={azimuth === 90 || azimuth === 270 ? 'true' : 'false'} onClick={() => setAzimuth(90)}>E–W</button>
            {windAz !== null ? <button type="button" class="model-compare-mode airspace-snap" aria-pressed={azimuth === windAz ? 'true' : 'false'} onClick={() => setAzimuth(windAz)}>Wind</button> : null}
          </div>
        </div>
      </div>

      <div class="airspace-strip" role="status" data-selected={selectedShelf ? '' : undefined}>{stripText}</div>
    </section>
  );
}
