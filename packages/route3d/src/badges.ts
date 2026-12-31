/** Climb colours (`@av/contracts/units`) and cached high-DPI 3D sprite badges. */
import * as THREE from 'three';
import { climbBandForNet, MARGINAL_CLIMB_MPS } from '@av/contracts/units';
import type { Route3DFormat } from './contract.ts';

export const TERRAIN_EXAG = 1.15;

export function overlayColor(hexOrColor: string | number | THREE.Color): THREE.Color {
  return new THREE.Color(hexOrColor);
}

/** Climb band colour (`CLIMB_BANDS`); null without a climb a glider can use. */
export function liftColorHexFor(climbMps: number | null): string | null {
  return climbMps !== null && climbMps >= MARGINAL_CLIMB_MPS ? (climbBandForNet(climbMps)?.color ?? null) : null;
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

const badgeTextures = new Map<string, THREE.CanvasTexture>();

/** A cached label in a pill, `h` px tall and as wide as `w`; null without a canvas. */
function badgeTexture(label: string, strokeHex: string, w: number, h: number, pillW: number, fontPx: number): THREE.CanvasTexture | null {
  if (typeof document === 'undefined') return null;
  const key = `${label}|${strokeHex}|${h}`;
  const existing = badgeTextures.get(key);
  if (existing) return existing;

  const canvas = document.createElement('canvas');
  canvas.width = w;
  canvas.height = h;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  drawRoundedPill(ctx, w, h, pillW, fontPx + 15, strokeHex, 4, 'rgba(15, 23, 42, 0.84)');
  ctx.font = `700 ${fontPx}px -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#ffffff';
  ctx.fillText(label, w / 2, h / 2 + 1);

  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.minFilter = THREE.LinearFilter;
  tex.magFilter = THREE.LinearFilter;
  badgeTextures.set(key, tex);
  return tex;
}

/** A wind speed, with the gust where it reads stronger: `25 G 27`. */
export function windLabel(format: Route3DFormat, mps: number, gustMps: number | null = null): string {
  const wind = format.wind(mps);
  const gust = gustMps !== null && gustMps > mps ? format.gust(gustMps) : wind;
  return gust === wind ? wind : `${wind} G ${gust}`;
}

export const getWindSpeedTexture = (format: Route3DFormat, mps: number, gustMps?: number | null): THREE.CanvasTexture | null =>
  getMarkTexture(windLabel(format, mps, gustMps), format.windColour(mps));

/** A short label in the badge of the wind. */
export function getMarkTexture(label: string, strokeHex: string): THREE.CanvasTexture | null {
  const pillW = label.length > 3 ? label.length * 17 + 32 : Math.max(66, label.length * 24 + 28);
  return badgeTexture(label, strokeHex, Math.max(128, pillW + 12), 64, pillW, 30);
}

/** Frees the badge pictures with the last 3D viewer. */
export function disposeBadgeTextures(): void {
  for (const tex of badgeTextures.values()) tex.dispose();
  badgeTextures.clear();
}

export function getTolHeightTexture(label: string, strokeHex: string): THREE.CanvasTexture | null {
  return badgeTexture(label, strokeHex, 192, 56, Math.min(182, Math.max(108, label.length * 17 + 30)), 24);
}

export interface WindBadgeEntry {
  readonly sprite: THREE.Sprite;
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

/** Badge heights on screen, px: text of 30 px in 64 and 24 px in 56 draws at 12 px or more. */
export const WIND_BADGE_PX = 26;
const TOL_BADGE_PX = 28;

/** World height that draws `px` tall at `dist`, m. The viewer keeps `camera.userData.viewportPx`, the canvas height. */
export function badgeWorldH(camera: THREE.PerspectiveCamera, dist: number, px: number): number {
  const viewportPx = (camera.userData['viewportPx'] as number | undefined) ?? 800;
  return (px * 2 * dist * Math.tan((camera.fov * Math.PI) / 360)) / viewportPx;
}

/** A wind badge that sits on its arrow. Its depth is nearer than its place, so the slope beside it does not cut the label. */
export function buildWindBadge(map: THREE.Texture | null = null): THREE.Sprite {
  const mat = new THREE.SpriteMaterial({ map, transparent: true, depthTest: true, depthWrite: false });
  mat.onBeforeCompile = shader => {
    shader.vertexShader = shader.vertexShader.replace(
      '#include <logdepthbuf_vertex>',
      'gl_Position = projectionMatrix * vec4(mvPosition.xyz * 0.87, 1.0);\n#include <logdepthbuf_vertex>'
    );
  };
  const sprite = new THREE.Sprite(mat);
  sprite.center.set(0.5, 0);
  sprite.renderOrder = 10;
  sprite.visible = false;
  return sprite;
}

/** Sizes a wind badge, `h` m tall in the world, to its label. */
export function scaleWindBadge(sprite: THREE.Sprite, h: number): void {
  const { width, height } = sprite.material.map!.image as HTMLCanvasElement;
  sprite.scale.set((h * width) / height, h, 1);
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
    scaleWindBadge(e.sprite, badgeWorldH(camera, dist, WIND_BADGE_PX));
    const fade = dist <= fadeStartM ? 1 : Math.max(0, 1 - (dist - fadeStartM) / (maxDistM - fadeStartM));
    e.sprite.material.opacity = 0.92 * fade;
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
    const worldH = badgeWorldH(camera, dist, TOL_BADGE_PX);
    e.sprite.scale.set(worldH * (192 / 56), worldH, 1);
    const fade = dist <= fadeStartM ? 1 : Math.max(0, 1 - (dist - fadeStartM) / (maxDistM - fadeStartM));
    e.mat.opacity = 0.9 * fade;
  }
}
