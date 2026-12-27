/** Lazy-loaded fixed-hour mountain-wave cross-section for Route Planner Wave mode. */
import { formatAltitude, formatClimbRate, type DisplayUnits, type PinnedBuild } from '@av/client';
import { fetchTransect } from '@av/client/transect';
import { DEFAULT_REQUEST_TIMEOUT_MS } from '@av/contracts/format';
import type { TransectColumn, TransectResponse } from '@av/contracts/transect';
import type { WindgramTheme } from '@av/windgram';
import { useLayoutEffect, useMemo, useRef, useState } from 'preact/hooks';
import { online } from '../../platform/network';
import { distanceText } from '../../ui/distance';
import type { Turnpoint } from '@av/client/route/model';

const W_MASK_MPS = 0.5;
const CLOUD_RH_THRESHOLD = 90;
const ISENTROPE_STEP_K = 2;
const ROTOR_AGL_MAX_M = 1600;
const VIEW_W = 640, VIEW_H = 216, PAD_L = 44, PAD_R = 10, PAD_T = 22, PAD_B = 22;
const PLOT_W = VIEW_W - PAD_L - PAD_R, PLOT_H = VIEW_H - PAD_T - PAD_B;

interface WaveTransectProps {
  readonly active?: boolean;
  readonly build: PinnedBuild | null;
  readonly points: readonly Turnpoint[];
  readonly frameId: string | null;
  readonly baseUrl: string;
  readonly units: DisplayUnits;
  readonly theme: WindgramTheme;
  readonly onScrub: (atM: number | null) => void;
  readonly fetchImpl?: typeof fetch;
}

/** Diverging vertical-velocity fill; returns null when |w| < 0.5 m/s. */
export function wFillColor(wMps: number): string | null {
  if (!Number.isFinite(wMps) || Math.abs(wMps) < W_MASK_MPS) return null;
  const mag = Math.min(1, (Math.abs(wMps) - W_MASK_MPS) / 3.5);
  const alpha = (0.28 + mag * 0.52).toFixed(2);
  if (wMps > 0) {
    const g = Math.round(180 - mag * 125), b = Math.round(45 - mag * 25);
    return `rgba(235,${g},${b},${alpha})`;
  }
  const r = Math.round(80 - mag * 50), g = Math.round(165 - mag * 85);
  return `rgba(${r},${g},235,${alpha})`;
}

function interpolateAtZ(col: TransectColumn, field: 'theta' | 'w' | 'rh' | 'uAlong', targetZ: number): number | null {
  if (col.status !== 'valid') return null;
  const zs = col.z, vals = col[field];
  let prevZ: number | null = null, prevV: number | null = null;
  for (let i = 0; i < zs.length; i++) {
    const z = zs[i], v = vals[i];
    if (z === null || v === null) { prevZ = prevV = null; continue; }
    if (Math.abs(z - targetZ) < 1e-3) return v;
    if (z > targetZ) {
      if (prevZ === null || prevV === null) return null;
      const t = (targetZ - prevZ) / (z - prevZ);
      return prevV + t * (v - prevV);
    }
    prevZ = z; prevV = v;
  }
  return null;
}

interface RectCell { readonly x0: number; readonly x1: number; readonly z0: number; readonly z1: number }
interface IsentropeContour { readonly thetaK: number; readonly segments: readonly [number, number, number, number][] }

/** The top of the air a foot-launched pilot uses: about FL195, or this far over the route's highest ground where that is higher. */
const FLYABLE_TOP_M = 6000, OVER_TERRAIN_M = 3000;

/**
 * The section's height range: from the lowest ground to the flyable top, within the model's levels. It follows the
 * terrain alone, so the axis holds still from hour to hour.
 */
function altitudeRange(transect: TransectResponse): { minZ: number; maxZ: number } {
  let minZ = Infinity, maxZ = -Infinity, peak = -Infinity;
  for (const col of transect.columns) {
    if (col.terrainM !== null) { minZ = Math.min(minZ, col.terrainM); peak = Math.max(peak, col.terrainM); }
    for (const z of col.z) if (z !== null) { minZ = Math.min(minZ, z); maxZ = Math.max(maxZ, z); }
  }
  if (!Number.isFinite(minZ) || !Number.isFinite(maxZ) || maxZ <= minZ) return { minZ: 0, maxZ: FLYABLE_TOP_M };
  const floor = Math.max(0, Math.floor(minZ / 500) * 500);
  const ceil = Math.ceil(Math.min(maxZ, Math.max(FLYABLE_TOP_M, peak + OVER_TERRAIN_M)) / 500) * 500;
  return { minZ: floor, maxZ: Math.max(floor + 1000, ceil) };
}

/** Marching-squares 2 K potential-temperature contour segments in (distanceM, zM) space. */
export function extractIsentropes(transect: TransectResponse, stepK = ISENTROPE_STEP_K): IsentropeContour[] {
  const cols = transect.columns;
  if (cols.length < 2) return [];
  const { minZ, maxZ } = altitudeRange(transect);
  const nz = 28, dz = (maxZ - minZ) / (nz - 1);
  const grid: (number | null)[][] = [];
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < cols.length; i++) {
    const row: (number | null)[] = [];
    for (let j = 0; j < nz; j++) {
      const z = minZ + j * dz;
      const v = cols[i]!.status === 'valid' && (cols[i]!.terrainM === null || z >= cols[i]!.terrainM!) ? interpolateAtZ(cols[i]!, 'theta', z) : null;
      row.push(v);
      if (v !== null) { lo = Math.min(lo, v); hi = Math.max(hi, v); }
    }
    grid.push(row);
  }
  if (!Number.isFinite(lo) || !Number.isFinite(hi)) return [];
  const startK = Math.ceil(lo / stepK) * stepK, endK = Math.floor(hi / stepK) * stepK;
  const contours: IsentropeContour[] = [];
  for (let level = startK; level <= endK; level += stepK) {
    const segments: [number, number, number, number][] = [];
    for (let i = 0; i < cols.length - 1; i++) {
      const x0 = cols[i]!.distanceM, x1 = cols[i + 1]!.distanceM;
      for (let j = 0; j < nz - 1; j++) {
        const a = grid[i]![j]!, b = grid[i + 1]![j]!, c = grid[i + 1]![j + 1]!, d = grid[i]![j + 1]!;
        if (a === null || b === null || c === null || d === null) continue;
        const z0 = minZ + j * dz, z1 = z0 + dz;
        const pts: [number, number][] = [];
        const edge = (v0: number, v1: number, px0: number, pz0: number, px1: number, pz1: number) => {
          if ((v0 < level && v1 >= level) || (v1 < level && v0 >= level)) {
            const t = (level - v0) / (v1 - v0);
            pts.push([px0 + t * (px1 - px0), pz0 + t * (pz1 - pz0)]);
          }
        };
        edge(a, b, x0, z0, x1, z0);
        edge(b, c, x1, z0, x1, z1);
        edge(c, d, x1, z1, x0, z1);
        edge(d, a, x0, z1, x0, z0);
        if (pts.length >= 2) segments.push([pts[0]![0], pts[0]![1], pts[1]![0], pts[1]![1]]);
        if (pts.length === 4) segments.push([pts[2]![0], pts[2]![1], pts[3]![0], pts[3]![1]]);
      }
    }
    if (segments.length) contours.push({ thetaK: level, segments });
  }
  return contours;
}

/** Cloud deck cells where RH >= 90%. */
export function extractCloudCells(transect: TransectResponse, thresholdRh = CLOUD_RH_THRESHOLD): RectCell[] {
  const cols = transect.columns, cells: RectCell[] = [];
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    if (col.status !== 'valid') continue;
    const x0 = i === 0 ? col.distanceM : (cols[i - 1]!.distanceM + col.distanceM) / 2;
    const x1 = i === cols.length - 1 ? col.distanceM : (col.distanceM + cols[i + 1]!.distanceM) / 2;
    for (let k = 0; k < col.z.length; k++) {
      const z = col.z[k], rh = col.rh[k];
      if (z === null || rh === null || rh < thresholdRh) continue;
      const zPrev = k > 0 ? col.z[k - 1] : col.terrainM;
      const zNext = k < col.z.length - 1 ? col.z[k + 1] : null;
      const z0 = zPrev !== null ? (zPrev + z) / 2 : z - 125;
      const z1 = zNext !== null ? (z + zNext) / 2 : z + 125;
      cells.push({ x0, x1, z0, z1 });
    }
  }
  return cells;
}

/** True when the model resolves waves and column spacing stays within 3× the native grid. */
export function isRouteWaveCapable(transect: TransectResponse): boolean {
  if (!transect.waveCapable) return false;
  const cols = transect.columns.length;
  if (cols < 2 || !(transect.gridKm > 0)) return false;
  return transect.lengthM / (cols - 1) <= 3 * transect.gridKm * 1000;
}

/** Lee-rotor hazard bands, gated strictly on route wave capability (gridKm <= 3.5 and spacing <= 3× gridKm). */
export function detectLeeRotorBands(transect: TransectResponse): RectCell[] {
  if (!isRouteWaveCapable(transect)) return [];
  const cols = transect.columns, bands: RectCell[] = [];
  for (let i = 0; i < cols.length; i++) {
    const col = cols[i]!;
    if (col.status !== 'valid' || col.terrainM === null) continue;
    const x0 = i === 0 ? col.distanceM : (cols[i - 1]!.distanceM + col.distanceM) / 2;
    const x1 = i === cols.length - 1 ? col.distanceM : (col.distanceM + cols[i + 1]!.distanceM) / 2;
    // Detect low-level rotor: along-track wind reversal or shear within 1.6 km AGL.
    let minRotorZ = Infinity, maxRotorZ = -Infinity, previous = -1;
    for (let k = 0; k < col.z.length; k++) {
      const z = col.z[k], u = col.uAlong[k];
      if (z === null || u === null || z < col.terrainM || z > col.terrainM + ROTOR_AGL_MAX_M) continue;
      // Opposite measured winds establish a reversal across a hole. A shear step needs adjacent levels.
      const prevU = previous < 0 ? null : col.uAlong[previous];
      const reversal = prevU !== null && ((prevU > 2 && u < -1) || (prevU < -2 && u > 1));
      const shear = prevU !== null && previous === k - 1 && Math.abs(u - prevU) >= 8;
      if (reversal || shear) {
        minRotorZ = Math.min(minRotorZ, z);
        maxRotorZ = Math.max(maxRotorZ, z);
      }
      previous = k;
    }
    if (Number.isFinite(minRotorZ)) {
      bands.push({ x0, x1, z0: Math.max(col.terrainM, minRotorZ - 150), z1: maxRotorZ + 150 });
    }
  }
  return bands;
}

export function WaveTransect({ active = true, build, points, frameId, baseUrl, units, theme, onScrub, fetchImpl }: WaveTransectProps) {
  const [retry, setRetry] = useState(0);
  const request = useMemo(() => build && frameId && points.length >= 2 ? { build, frameId, points, baseUrl, fetchImpl, retry } : null,
    [baseUrl, build, fetchImpl, frameId, points, retry]);
  const [result, setResult] = useState<{ request: typeof request; data: TransectResponse | null }>();
  const data = result?.request === request ? result.data : undefined;
  const offline = active && !data && !online.value;
  const [hover, setHover] = useState<{ col: number; zM: number } | null>(null);
  const svgRef = useRef<SVGSVGElement>(null);
  const activeScrub = useRef<typeof onScrub | null>(null);

  useLayoutEffect(() => {
    if (!active || offline || !request || data !== undefined) return;
    const ctrl = new AbortController();
    const timer = setTimeout(() => {
      ctrl.abort();
      setResult({ request, data: null });
    }, DEFAULT_REQUEST_TIMEOUT_MS);
    void fetchTransect(request, request.build, { points: request.points, frame: request.frameId, signal: ctrl.signal })
      .catch(() => null)
      .then(data => {
        clearTimeout(timer);
        if (!ctrl.signal.aborted) setResult({ request, data });
      });
    return () => {
      clearTimeout(timer);
      ctrl.abort();
    };
  }, [active, offline, request, data]);

  useLayoutEffect(() => {
    setHover(null);
    return () => {
      activeScrub.current?.(null);
      activeScrub.current = null;
    };
  }, [active, request]);

  const scene = useMemo(() => {
    if (!data) return null;
    const { minZ, maxZ } = altitudeRange(data);
    const len = Math.max(1, data.lengthM);
    const sx = (d: number) => PAD_L + (d / len) * PLOT_W;
    const sy = (z: number) => PAD_T + PLOT_H - ((z - minZ) / (maxZ - minZ)) * PLOT_H;
    const wCells: { x: number; y: number; w: number; h: number; fill: string }[] = [];
    for (let i = 0; i < data.columns.length; i++) {
      const col = data.columns[i]!;
      if (col.status !== 'valid') continue;
      const x0 = sx(i === 0 ? col.distanceM : (data.columns[i - 1]!.distanceM + col.distanceM) / 2);
      const x1 = sx(i === data.columns.length - 1 ? col.distanceM : (col.distanceM + data.columns[i + 1]!.distanceM) / 2);
      for (let k = 0; k < col.z.length; k++) {
        const z = col.z[k], wVal = col.w[k];
        if (z === null || wVal === null) continue;
        const fill = wFillColor(wVal);
        if (!fill) continue;
        const zPrev = k > 0 ? col.z[k - 1] : col.terrainM;
        const zNext = k < col.z.length - 1 ? col.z[k + 1] : null;
        const yBot = sy(Math.max(minZ, zPrev !== null ? (zPrev + z) / 2 : z - 125));
        const yTop = sy(Math.min(maxZ, zNext !== null ? (z + zNext) / 2 : z + 125));
        if (yBot > yTop) wCells.push({ x: x0, y: yTop, w: Math.max(1, x1 - x0 + 0.5), h: yBot - yTop + 0.5, fill });
      }
    }
    const rectangles = (cells: RectCell[]) => cells.filter(c => c.z0 < maxZ && c.z1 > minZ && c.z1 > c.z0).map(c => {
      const x = sx(c.x0), y = sy(Math.min(maxZ, c.z1));
      return { x, y, w: Math.max(1, sx(c.x1) - x + 0.5), h: Math.max(1, sy(Math.max(minZ, c.z0)) - y) };
    });
    const clouds = rectangles(extractCloudCells(data)), rotors = rectangles(detectLeeRotorBands(data));
    const isentropes = extractIsentropes(data).map(c => ({
      thetaK: c.thetaK,
      d: c.segments.map(([x0, z0, x1, z1]) => `M${sx(x0).toFixed(1)} ${sy(z0).toFixed(1)}L${sx(x1).toFixed(1)} ${sy(z1).toFixed(1)}`).join('')
    }));
    const terrainParts: string[] = [];
    let run: { x: number; y: number }[] = [];
    const flushTerrain = () => {
      if (run.length >= 2) {
        const yBot = (PAD_T + PLOT_H).toFixed(1);
        terrainParts.push(`M${run[0]!.x.toFixed(1)},${yBot} L${run.map(p => `${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' L')} L${run[run.length - 1]!.x.toFixed(1)},${yBot} Z`);
      }
      run = [];
    };
    for (const col of data.columns) {
      if (col.terrainM !== null) run.push({ x: sx(col.distanceM), y: sy(Math.max(minZ, col.terrainM)) });
      else flushTerrain();
    }
    flushTerrain();
    const terrainPath = terrainParts.join(' ');
    const altStep = (maxZ - minZ) > 6000 ? 2000 : 1000;
    const altTicks: number[] = [];
    for (let z = Math.ceil(minZ / altStep) * altStep; z <= maxZ; z += altStep) altTicks.push(z);
    return { minZ, maxZ, sx, sy, wCells, clouds, rotors, isentropes, terrainPath, altTicks };
  }, [data]);

  if (!active) return null;
  if (offline) return <div class="route-profile wave-empty" data-empty role="status">Offline</div>;
  if (data === null) {
    return (
      <div class="route-profile wave-empty" data-empty role="status">
        <button type="button" class="route-ooh-action" aria-label="Retry transect" onClick={() => setRetry(r => r + 1)}>↻</button>
      </div>
    );
  }
  if (request && !data) return <div class="route-profile" data-empty aria-busy="true"><span class="route-progress" data-run /></div>;
  if (!data || !scene) return <div class="route-profile" data-empty />;

  const dark = theme === 'navy' || theme === 'window';
  const bg = dark ? '#0d1522' : '#f4f7fb';
  const fg = dark ? '#cbd5e1' : '#334155';
  const mutedFg = dark ? '#94a3b8' : '#475569';
  const gridCol = dark ? 'rgba(148,163,184,0.18)' : 'rgba(51,65,85,0.14)';
  const thetaCol = dark ? 'rgba(226,232,240,0.45)' : 'rgba(30,41,59,0.42)';
  const cloudFill = dark ? 'rgba(226,232,240,0.24)' : 'rgba(148,163,184,0.34)';
  const terrainFill = dark ? '#1e293b' : '#64748b';
  const waveCapable = isRouteWaveCapable(data);

  const onPointerMove = (e: PointerEvent) => {
    const rect = svgRef.current?.getBoundingClientRect();
    if (!rect || !rect.width || !rect.height) return;
    // The SVG fits its viewBox with the default xMidYMid meet transform.
    const scale = Math.min(rect.width / VIEW_W, rect.height / VIEW_H);
    const x = (e.clientX - rect.left - rect.width / 2) / scale + VIEW_W / 2;
    const y = (e.clientY - rect.top - rect.height / 2) / scale + VIEW_H / 2;
    if (x < PAD_L || x > VIEW_W - PAD_R || y < PAD_T || y > VIEW_H - PAD_B) {
      setHover(null);
      onScrub(null);
      return;
    }
    const fx = (x - PAD_L) / PLOT_W, fy = 1 - (y - PAD_T) / PLOT_H;
    const colIdx = Math.min(data.columns.length - 1, Math.round(fx * (data.columns.length - 1)));
    const zM = scene.minZ + fy * (scene.maxZ - scene.minZ);
    setHover({ col: colIdx, zM });
    activeScrub.current = onScrub;
    onScrub(data.columns[colIdx]!.distanceM);
  };

  const hovered = hover ? data.columns[hover.col] : null;
  const hoverW = hovered ? interpolateAtZ(hovered, 'w', hover!.zM) : null;
  const hoverTheta = hovered ? interpolateAtZ(hovered, 'theta', hover!.zM) : null;
  const hoverRh = hovered ? interpolateAtZ(hovered, 'rh', hover!.zM) : null;

  return (
    <div class="route-profile wave-profile" data-wave-capable={waveCapable ? 'true' : 'false'}>
      <svg ref={svgRef} class="wave-svg" viewBox={`0 0 ${VIEW_W} ${VIEW_H}`} role="img" aria-label="Wave cross-section"
        onPointerMove={onPointerMove} onPointerLeave={() => { setHover(null); activeScrub.current = null; onScrub(null); }}>
        <defs>
          <pattern id="wave-rotor-hatch" width="6" height="6" patternUnits="userSpaceOnUse" patternTransform="rotate(45)">
            <line x1="0" y1="0" x2="0" y2="6" stroke={dark ? '#f59e0b' : '#b45309'} stroke-width="1.5" stroke-opacity="0.85" />
          </pattern>
          <clipPath id="wave-plot-clip"><rect x={PAD_L} y={PAD_T} width={PLOT_W} height={PLOT_H} /></clipPath>
        </defs>
        <rect x="0" y="0" width={VIEW_W} height={VIEW_H} fill={bg} />
        {scene.altTicks.map(z => (
          <g key={z}>
            <line x1={PAD_L} y1={scene.sy(z)} x2={PAD_L + PLOT_W} y2={scene.sy(z)} stroke={gridCol} stroke-width="0.7" />
            <text x={PAD_L - 4} y={scene.sy(z) + 3} text-anchor="end" font-size="9" fill={fg}>{formatAltitude(z, units)}</text>
          </g>
        ))}
        <g clip-path="url(#wave-plot-clip)">
          {scene.wCells.map((c, i) => <rect key={i} x={c.x} y={c.y} width={c.w} height={c.h} fill={c.fill} />)}
          {scene.clouds.map((c, i) => <rect key={i} data-wave-cloud x={c.x} y={c.y} width={c.w} height={c.h} fill={cloudFill} />)}
          {scene.rotors.map((c, i) => <rect key={i} data-wave-rotor x={c.x} y={c.y} width={c.w} height={c.h} fill="url(#wave-rotor-hatch)" />)}
          {scene.isentropes.map(c => <path key={c.thetaK} data-isentrope={c.thetaK} d={c.d} fill="none" stroke={thetaCol} stroke-width="0.8" />)}
          {scene.terrainPath ? <path data-wave-terrain d={scene.terrainPath} fill={terrainFill} /> : null}
          {hovered ? <line x1={scene.sx(hovered.distanceM)} y1={PAD_T} x2={scene.sx(hovered.distanceM)} y2={PAD_T + PLOT_H} stroke={fg} stroke-width="0.9" stroke-dasharray="2 2" /> : null}
        </g>
        <text x={PAD_L} y={VIEW_H - 6} font-size="9" fill={fg}>0</text>
        <text x={PAD_L + PLOT_W / 2} y={VIEW_H - 6} text-anchor="middle" font-size="9" fill={fg}>{distanceText(data.lengthM / 2, units)}</text>
        <text x={PAD_L + PLOT_W} y={VIEW_H - 6} text-anchor="end" font-size="9" fill={fg}>{distanceText(data.lengthM, units)}</text>
        <text x={PAD_L} y="13" font-size="9.5" fill={!hovered && !waveCapable ? mutedFg : fg}>
          {hovered
            ? `${distanceText(hovered.distanceM, units)} · ${formatAltitude(Math.round(hover!.zM), units)}${hoverW !== null ? ` · ${hoverW > 0 ? '+' : ''}${formatClimbRate(hoverW, units)}` : ''}${hoverTheta !== null ? ` · ${Math.round(hoverTheta)} K` : ''}${hoverRh !== null ? ` · ${Math.round(hoverRh)}%` : ''}`
            : waveCapable ? 'Rotor' : `${data.gridKm >= 10 ? Math.round(data.gridKm) : data.gridKm.toFixed(1)} km`}
        </text>
      </svg>
    </div>
  );
}
