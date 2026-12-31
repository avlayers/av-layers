/** Shared scale colors, unit formatting (from `@av/contracts/units`), and cached high-DPI 3D sprite badges. */
import * as THREE from 'three';
import {
  CLIMB_BANDS,
  climbBandForNet,
  KNOTS_PER_MPS,
  KPH_PER_MPS,
  METRES_PER_FOOT,
  MPH_PER_MPS,
  WIND_SPEED_KNOT_THRESHOLDS
} from '@av/contracts/units';

export const TERRAIN_EXAG = 1.15;

export function overlayColor(hexOrColor: string | number | THREE.Color): THREE.Color {
  return new THREE.Color(hexOrColor);
}

/** Official Windmark climb-rate palette from `@av/contracts/units` (`CLIMB_BANDS`). */
export function liftColorHexFor(climbMps: number): string {
  const band = climbBandForNet(climbMps);
  return band ? band.color : CLIMB_BANDS[0].color;
}

export function liftColorFor(climbMps: number): THREE.Color {
  return overlayColor(liftColorHexFor(climbMps));
}

/** Wind speed color ramp anchored on `@av/contracts/units` WMO knot thresholds. */
export function windColorHexForMps(mps: number): string {
  const kt = mps * KNOTS_PER_MPS;
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.yellowMaxKt) return '#f87171';
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.whiteMaxKt) return '#fbbf24';
  if (kt >= WIND_SPEED_KNOT_THRESHOLDS.greenMaxKt * 0.55) return '#34d399';
  return '#7dd3fc';
}

export function windColorForMps(mps: number): THREE.Color {
  return overlayColor(windColorHexForMps(mps));
}

export function formatWindValue(mps: number, windUnit?: string | null): string {
  const u = (windUnit ?? 'km/h').toLowerCase();
  if (u.includes('mph')) return String(Math.round(mps * MPH_PER_MPS));
  if (u.includes('kt') || u.includes('kn')) return String(Math.round(mps * KNOTS_PER_MPS));
  if (u.includes('m/s') || u === 'ms') return mps >= 10 ? String(Math.round(mps)) : mps.toFixed(1);
  return String(Math.round(mps * KPH_PER_MPS));
}

export function formatTolHeight(
  topM: number,
  groundM: number,
  heightUnit?: 'ft' | 'm' | null,
  heightRef?: 'agl' | 'msl' | null
): string {
  const isAgl = heightRef === 'agl';
  const rawM = isAgl ? Math.max(0, topM - groundM) : topM;
  const prefix = isAgl ? '+' : '';
  if (heightUnit === 'ft') {
    const ft = Math.round(rawM / METRES_PER_FOOT / 50) * 50;
    return `${prefix}${ft} ft`;
  }
  const m = Math.round(rawM / 50) * 50;
  return `${prefix}${m} m`;
}

function drawRoundedPill(
  ctx: CanvasRenderingContext2D,
  w: number,
  h: number,
  pillW: number,
  pillH: number,
  strokeHex: string,
  lineWidth: number,
  fill: string
): void {
  const x = (w - pillW) / 2;
  const y = (h - pillH) / 2;
  const rad = pillH / 2;
  ctx.clearRect(0, 0, w, h);
  ctx.beginPath();
  ctx.moveTo(x + rad, y);
  ctx.lineTo(x + pillW - rad, y);
  ctx.arcTo(x + pillW, y, x + pillW, y + rad, rad);
  ctx.lineTo(x + pillW, y + pillH - rad);
  ctx.arcTo(x + pillW, y + pillH, x + pillW - rad, y + pillH, rad);
  ctx.lineTo(x + rad, y + pillH);
  ctx.arcTo(x, y + pillH, x, y + pillH - rad, rad);
  ctx.lineTo(x, y + rad);
  ctx.arcTo(x, y, x + rad, y, rad);
  ctx.closePath();
  ctx.fillStyle = fill;
  ctx.fill();
  ctx.lineWidth = lineWidth;
  ctx.strokeStyle = strokeHex;
  ctx.stroke();
}

const windSpeedTextureCache = new Map<string, THREE.CanvasTexture>();
const tolBadgeTextureCache = new Map<string, THREE.CanvasTexture>();

export function getWindSpeedTexture(label: string, strokeHex: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const key = `${label}|${strokeHex}`;
  const existing = windSpeedTextureCache.get(key);
  if (existing) return existing;

  const w = 128;
  const h = 64;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const pillW = Math.min(116, Math.max(66, label.length * 24 + 28));
  drawRoundedPill(ctx, w, h, pillW, 44, strokeHex, 4, 'rgba(15, 23, 42, 0.84)');

  ctx.font = '700 30px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, w / 2, h / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  windSpeedTextureCache.set(key, tex);
  return tex;
}

export function getTolHeightTexture(label: string, strokeHex: string): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const key = `${label}|${strokeHex}`;
  const existing = tolBadgeTextureCache.get(key);
  if (existing) return existing;

  const w = 192;
  const h = 56;
  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  const pillW = Math.min(182, Math.max(108, label.length * 17 + 30));
  drawRoundedPill(ctx, w, h, pillW, 40, strokeHex, 3.5, 'rgba(15, 23, 42, 0.82)');

  ctx.font = '700 24px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, w / 2, h / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  tolBadgeTextureCache.set(key, tex);
  return tex;
}

export interface WindBadgeEntry {
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  readonly levelIndex: number;
  stepM: number;
}

export interface TolBadgeEntry {
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  anchorX: number;
  anchorY: number;
  anchorZ: number;
  radiusM: number;
  readonly priority: number;
}

const tmpSpriteWorld = new THREE.Vector3();
const tmpCamRight = new THREE.Vector3();
const tmpTolPos = new THREE.Vector3();
const tmpTolNdc = new THREE.Vector3();
const placedNdcBuf: Array<[number, number]> = [];

export function updateWindBadgesForCamera(
  entries: readonly WindBadgeEntry[],
  camera: THREE.PerspectiveCamera,
  maxDistM: number
): void {
  const fadeStartM = maxDistM * 0.65;
  for (const e of entries) {
    if (!e.sprite.userData['active']) {
      e.sprite.visible = false;
      continue;
    }
    e.sprite.getWorldPosition(tmpSpriteWorld);
    const dist = camera.position.distanceTo(tmpSpriteWorld);
    if (dist > maxDistM || dist < 120) {
      e.sprite.visible = false;
      continue;
    }
    const stepPx = (e.stepM * TERRAIN_EXAG) / Math.max(1, dist * 0.00098);
    if (stepPx < 22 && e.levelIndex % 2 === 1) {
      e.sprite.visible = false;
      continue;
    }
    e.sprite.visible = true;
    const worldH = Math.max(44, Math.min(310, dist * 0.02));
    e.sprite.scale.set(worldH * 2.0, worldH, 1);
    const fade = dist <= fadeStartM ? 1 : Math.max(0, 1 - (dist - fadeStartM) / (maxDistM - fadeStartM));
    e.mat.opacity = 0.92 * fade;
  }
}

export function updateTolBadgesForCamera(
  entries: readonly TolBadgeEntry[],
  camera: THREE.PerspectiveCamera,
  maxDistM: number
): void {
  tmpCamRight.setFromMatrixColumn(camera.matrixWorld, 0).normalize();
  const fadeStartM = maxDistM * 0.65;
  let placedLen = 0;

  for (const e of entries) {
    if (!e.sprite.userData['active']) {
      e.sprite.visible = false;
      continue;
    }
    e.sprite.position.set(
      e.anchorX + tmpCamRight.x * (e.radiusM * 1.02),
      e.anchorY,
      e.anchorZ + tmpCamRight.z * (e.radiusM * 1.02)
    );
    e.sprite.getWorldPosition(tmpTolPos);
    const dist = camera.position.distanceTo(tmpTolPos);
    if (dist > maxDistM || dist < 140) {
      e.sprite.visible = false;
      continue;
    }
    tmpTolNdc.copy(tmpTolPos).project(camera);
    if (tmpTolNdc.z < -1 || tmpTolNdc.z > 1) {
      e.sprite.visible = false;
      continue;
    }
    let blocked = false;
    for (let i = 0; i < placedLen; i++) {
      const p = placedNdcBuf[i]!;
      if (Math.abs(p[0] - tmpTolNdc.x) < 0.14 && Math.abs(p[1] - tmpTolNdc.y) < 0.065) {
        blocked = true;
        break;
      }
    }
    if (blocked) {
      e.sprite.visible = false;
      continue;
    }
    if (placedLen < placedNdcBuf.length) {
      placedNdcBuf[placedLen]![0] = tmpTolNdc.x;
      placedNdcBuf[placedLen]![1] = tmpTolNdc.y;
    } else {
      placedNdcBuf.push([tmpTolNdc.x, tmpTolNdc.y]);
    }
    placedLen++;
    e.sprite.visible = true;
    const worldH = Math.max(46, Math.min(340, dist * 0.02));
    e.sprite.scale.set(worldH * (192 / 56), worldH, 1);
    const fade = dist <= fadeStartM ? 1 : Math.max(0, 1 - (dist - fadeStartM) / (maxDistM - fadeStartM));
    e.mat.opacity = 0.9 * fade;
  }
}
