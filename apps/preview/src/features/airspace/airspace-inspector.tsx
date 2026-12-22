import type { DisplayUnits, GeoPoint } from '@av/client';
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { register } from '../../app/dismiss-stack';
import { themeOption, type MapTheme } from '../../themes/registry';
import { Glyph } from '../../ui/glyphs';
import type { groundAlong } from '../route/route-ground';
import {
  airspaceSlice, DEFAULT_SLICE_RADIUS_M, SLICE_SAMPLE_COUNT, sliceSamplePoints,
  type AirspaceSliceData, type SliceShelf
} from './airspace-slice';
import {
  altitudeTicks, azimuthAxisLabels, chartFloorM, defaultAirspaceScale, formatLateralDist, formatShelfStrip,
  normalizeAzimuth, SCALE_PRESETS, scaleCeilingM, terrainMaxM, terrainMinM, type AirspaceScaleId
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
  readonly units: DisplayUnits;
  readonly theme: MapTheme;
  readonly onClose: () => void;
  readonly loadSlice?: typeof airspaceSlice;
  readonly loadGround?: typeof groundAlong;
}

const W = 420, H = 208, L = 66, R = 408, T = 14, B = 178, PW = R - L, PH = B - T;
const shelfKey = (s: SliceShelf) => `${s.id}:${Math.round(s.fromM)}`;
/** Plot y for `m` metres MSL on a chart spanning `floorM`..`ceilingM`, clamped to the plot. */
const yAt = (m: number, floorM: number, ceilingM: number) => B - ((Math.max(floorM, Math.min(ceilingM, m)) - floorM) / (ceilingM - floorM)) * PH;

function shelfPaint(kind: SliceShelf['kind'], ctl: string, nogo: string, caution: string, sel: boolean) {
  if (kind === 'nogo') return { c: nogo, op: sel ? 0.34 : 0.18, d: undefined, w: sel ? 2 : 1.2 };
  if (kind === 'danger') return { c: caution, op: sel ? 0.26 : 0.12, d: '5 3', w: sel ? 2 : 1.2 };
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
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const scalePinnedRef = useRef(false);
  const [scale, setScale] = useState<AirspaceScaleId>(() => defaultAirspaceScale(elevationM));
  const [azimuth, setAzimuth] = useState(90);
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const request = useMemo(() => ({ lat: at.lat, lon: at.lon, azimuthDeg: azimuth, levels, elevationM, loadGround, loadSlice }),
    [at.lat, at.lon, azimuth, levels, elevationM, loadGround, loadSlice]);
  const [section, setSection] = useState<{ request: typeof request; slice: AirspaceSliceData; ground: Float32Array }>();
  const current = section?.request === request ? section : null;
  const slice = current?.slice, ground = current?.ground ?? null;

  useLayoutEffect(() => {
    const el = dialogRef.current;
    closeRef.current?.focus();
    return el ? register(el, () => onCloseRef.current()) : undefined;
  }, []);

  useEffect(() => {
    scalePinnedRef.current = false;
    setScale(defaultAirspaceScale(elevationM));
  }, [at.lat, at.lon, elevationM]);

  useEffect(() => {
    const ac = new AbortController();
    setSelectedKey(null);
    const { lat, lon, azimuthDeg, levels, elevationM, loadGround, loadSlice } = request;
    const radiusM = DEFAULT_SLICE_RADIUS_M;
    const pts = sliceSamplePoints(lat, lon, azimuthDeg, radiusM, SLICE_SAMPLE_COUNT);
    const readGround = loadGround ? loadGround(pts, ac.signal) : import('../route/route-ground').then(m => m.groundAlong(pts, ac.signal));
    void readGround.catch(() => new Float32Array(pts.length).fill(NaN)).then(async ground => {
      if (ac.signal.aborted) return;
      let slice: AirspaceSliceData;
      try { slice = await (loadSlice ?? airspaceSlice)({ lat, lon, azimuthDeg, radiusM, groundM: ground, levels }); }
      catch { slice = { radiusM, azimuthDeg, shelves: [], footprints: [], tileFailed: true }; }
      if (ac.signal.aborted) return;
      const maxM = terrainMaxM(ground, elevationM);
      if (!scalePinnedRef.current && maxM !== null && defaultAirspaceScale(maxM) === 'fl250') setScale('fl250');
      setSection({ request, slice, ground });
    });
    return () => ac.abort();
  }, [request]);

  const ceilingM = scaleCeilingM(scale), radiusM = slice?.radiusM ?? DEFAULT_SLICE_RADIUS_M;
  const { airspaceControl, airspaceNoGo, airspaceCaution } = themeOption(theme).basemap;
  const floorM = useMemo(() => chartFloorM(scale, units, terrainMinM(ground, elevationM)), [scale, units, ground, elevationM]);
  const ticks = useMemo(() => altitudeTicks(scale, units, floorM), [scale, units, floorM]);
  const axis = azimuthAxisLabels(azimuth);
  const xOf = (m: number) => L + ((m + radiusM) / (2 * radiusM)) * PW;
  const yOf = (m: number) => yAt(m, floorM, ceilingM);

  // Break terrain silhouette across NaN gaps so missing DEM never draws a false flat plateau.
  const terrainPath = useMemo(() => {
    if (!ground?.length) return '';
    const n = ground.length, segs: string[] = [];
    let start = -1;
    const closeSeg = (end: number) => {
      const x0 = L + (n > 1 ? (start / (n - 1)) * PW : 0), x1 = L + (n > 1 ? (end / (n - 1)) * PW : 0);
      const pts = [`M${x0.toFixed(1)} ${B}`];
      for (let k = start; k <= end; k++) {
        const x = L + (n > 1 ? (k / (n - 1)) * PW : 0);
        const y = yAt(ground[k]!, floorM, ceilingM);
        pts.push(`L${x.toFixed(1)} ${y.toFixed(1)}`);
      }
      pts.push(`L${x1.toFixed(1)} ${B}Z`);
      segs.push(pts.join(' '));
    };
    for (let i = 0; i < n; i++) {
      const ok = Number.isFinite(ground[i]!);
      if (ok && start === -1) start = i;
      else if (!ok && start !== -1) { closeSeg(i - 1); start = -1; }
    }
    if (start !== -1) closeSeg(n - 1);
    return segs.join(' ');
  }, [ground, floorM, ceilingM]);

  const shelfLabel = (s: SliceShelf) => `${s.kind === 'danger' ? 'Caution ' : ''}${formatShelfStrip(s, units)}`;
  const visibleShelves = useMemo(() => (slice?.shelves ?? []).filter(s => s.terrainMissing || ((s.floorM ?? 0) < ceilingM && (s.ceilingM ?? ceilingM) > floorM)), [slice, floorM, ceilingM]);
  const selectedShelf = useMemo(() => (selectedKey ? visibleShelves.find(s => shelfKey(s) === selectedKey) ?? null : null), [selectedKey, visibleShelves]);

  const stepZone = (by: number) => {
    // The SVG stacks by hazard. Traverse the same shelves from left to right.
    const zones = [...visibleShelves].sort((a, b) => a.fromM - b.fromM);
    const i = selectedShelf ? zones.indexOf(selectedShelf) : by > 0 ? -1 : 0;
    setSelectedKey(shelfKey(zones[(i + by + zones.length) % zones.length]!));
  };

  const dragCompass = (e: PointerEvent) => {
    const r = (e.currentTarget as Element).getBoundingClientRect();
    const dx = e.clientX - (r.left + r.width / 2), dy = e.clientY - (r.top + r.height / 2);
    if (dx * dx + dy * dy >= 4) setAzimuth(normalizeAzimuth(Math.atan2(dx, -dy) * 180 / Math.PI));
  };

  const windAz = windFromDeg != null && Number.isFinite(windFromDeg) ? normalizeAzimuth(windFromDeg) : null;
  const azRad = azimuth * Math.PI / 180, axX = Math.sin(azRad) * 17, axY = -Math.cos(azRad) * 17;
  const cx = xOf(0);
  const zones = (shelves: readonly SliceShelf[]) => new Set(shelves.map(s => s.id)).size;
  const total = slice ? zones(slice.shelves) : 0, visible = zones(visibleShelves);
  const count = `${visible === total ? '' : visible + '/'}${total} ${total === 1 ? 'zone' : 'zones'}`;
  const stripText = !slice ? 'Loading…' : slice.tileFailed ? (total ? `Partial · ${count}` : 'Airspace unavailable')
    : `${count} · ${formatLateralDist(radiusM, units)}`;

  return (
    <section ref={dialogRef} id="airspace-inspector" class="airspace-inspector" role="dialog" aria-label={`Airspace, ${title}`} onClick={e => e.stopPropagation()}>
      <header class="as-row">
        <span class="point-summary-place" title={title}>{title}</span>
        <div class="model-compare-modes as-scale" role="group" aria-label="Altitude scale">
          {SCALE_PRESETS.map(p => (
            <button key={p.id} type="button" class="model-compare-mode airspace-scale-pill" aria-pressed={scale === p.id ? 'true' : 'false'}
              onClick={() => { scalePinnedRef.current = true; setScale(p.id); }}>{p.label}</button>
          ))}
        </div>
        <button ref={closeRef} type="button" class="point-close" aria-label="Close airspace" onClick={() => onCloseRef.current()}><Glyph id="close" width={12} height={12} /></button>
      </header>

      <div class="as-row as-stage">
        <svg class="as-svg" data-loading={current ? undefined : ''} viewBox={`0 0 ${W} ${H}`} role="group" aria-label={`Airspace cross-section ${axis.left} to ${axis.right}`} onClick={() => setSelectedKey(null)}>
          <defs>
            <pattern id="as-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
              <line x1="0" y1="0" x2="0" y2="6" stroke="var(--av-text-muted)" stroke-width="1.5" opacity="0.55" />
            </pattern>
            <clipPath id="as-above-floor"><rect x="0" y="0" width={W} height={B} /></clipPath>
          </defs>
          {ticks.map(t => <line key={t.m} stroke="var(--av-border-subtle)" stroke-width="0.8" x1={L} y1={yOf(t.m)} x2={R} y2={yOf(t.m)} />)}
          <line stroke="var(--av-text-muted)" stroke-width="1" stroke-dasharray="3 3" opacity="0.65" x1={cx} y1={T} x2={cx} y2={B} />
          <g clip-path="url(#as-above-floor)">{visibleShelves.map(s => {
            const key = shelfKey(s), sel = s === selectedShelf;
            const pt = shelfPaint(s.kind, airspaceControl, airspaceNoGo, airspaceCaution, sel);
            const x1 = xOf(s.fromM), x2 = xOf(s.toM);
            const y1 = s.terrainMissing && s.ceilingM === null ? T : yOf(Math.min(ceilingM, s.ceilingM ?? ceilingM));
            const y2 = s.terrainMissing && s.floorM === null ? B : yOf(s.floorM ?? floorM);
            return (
              <rect key={key} class="airspace-shelf" data-shelf-id={s.id} data-kind={s.kind}
                data-terrain-missing={s.terrainMissing ? '' : undefined}
                data-selected={sel ? '' : undefined} data-dim={selectedShelf && !sel ? '' : undefined}
                x={x1} y={y1} width={Math.max(3, x2 - x1)} height={Math.max(3, y2 - y1)}
                fill={s.terrainMissing ? 'url(#as-hatch)' : pt.c} fill-opacity={s.terrainMissing ? (sel ? 0.85 : 0.5) : pt.op}
                stroke={pt.c} stroke-width={pt.w} stroke-dasharray={s.terrainMissing ? '3 3' : pt.d}
                tabIndex={0} role="button" aria-label={shelfLabel(s)} aria-pressed={sel ? 'true' : 'false'}
                onClick={e => { e.stopPropagation(); setSelectedKey(sel ? null : key); }}
                onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); e.stopPropagation(); setSelectedKey(sel ? null : key); } }} />
            );
          })}</g>
          {terrainPath ? <path class="airspace-terrain" fill="color-mix(in srgb, var(--av-text-muted) 26%, var(--av-surface-subtle))" stroke="var(--av-text-muted)" stroke-width="1.2" d={terrainPath} /> : null}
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
          <g fill="var(--av-text-muted)" font-size="16.5" font-weight="600">
            {ticks.map((t, i) => {
              const y = yOf(t.m);
              if (i && i < ticks.length - 1 && (y < T + 18 || y > B - 18)) return null;
              return <text key={t.m} x={L - 4} y={y + 5} text-anchor="end">{t.label}</text>;
            })}
            {!noLift && liftMslM !== null && Number.isFinite(liftMslM) && liftMslM <= ceilingM ? (
              <text x={cx + 27} y={yOf(liftMslM) + 3}>{cloudBase ? 'Base' : 'TOL'}</text>
            ) : null}
            {[-radiusM, 0, radiusM].map(m => (
              <text key={m} x={xOf(m)} y={H - 4} text-anchor={m === -radiusM ? 'start' : m === radiusM ? 'end' : 'middle'}>
                {m === 0 ? '0' : `${m > 0 ? '+' : '−'}${formatLateralDist(Math.abs(m), units)}`}
              </text>
            ))}
            <text x={L + 2} y={T + 16}>{axis.left}</text>
            <text x={R - 2} y={T + 16} text-anchor="end">{axis.right}</text>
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
                const caution = poly.kind === 'danger', { c } = shelfPaint(poly.kind, airspaceControl, airspaceNoGo, airspaceCaution, false);
                const d = poly.rings.map(ring => ring.map(([ex, ny], i) => `${i ? 'L' : 'M'}${((ex / (radiusM / 1000)) * 17.5).toFixed(1)} ${((-ny / (radiusM / 1000)) * 17.5).toFixed(1)}`).join(' ') + 'Z').join(' ');
                return <path key={poly.id} d={d} fill={c} fill-opacity={caution ? '0.11' : '0.16'} stroke={c} stroke-width="0.6" stroke-dasharray={caution ? '2 1.5' : undefined} />;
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

      <div class="as-row airspace-strip">
        {visibleShelves.length > 0 && <button type="button" class="point-close" aria-label="Previous zone" onClick={() => stepZone(-1)}>‹</button>}
        <div class="as-picker">
          <span role="status">{selectedShelf ? <>{selectedShelf.kind === 'danger' && <><span class="as-caution-icon" style={{ '--swatch-bg': airspaceCaution }}><Glyph id="warn" width={12} height={12} /></span><span class="sr-only">Caution </span></>}{slice?.tileFailed && 'Partial · '}{formatShelfStrip(selectedShelf, units)}</> : stripText}</span>
          {visibleShelves.length > 0 && <>
            <span aria-hidden="true"> ▾</span>
            <select aria-label="Airspace zones" value={selectedShelf ? shelfKey(selectedShelf) : ''}
              onChange={event => setSelectedKey(event.currentTarget.value || null)}>
              <option value="">{stripText}</option>
              {visibleShelves.map(s => <option key={shelfKey(s)} value={shelfKey(s)}>{shelfLabel(s)}</option>)}
            </select>
          </>}
        </div>
        {visibleShelves.length > 0 && <button type="button" class="point-close" aria-label="Next zone" onClick={() => stepZone(1)}>›</button>}
      </div>
    </section>
  );
}
