/** GPU-pooled active-character Top-of-Lift circles, route TOL envelope, nearby peak circles & launch sounding mast. */
import * as THREE from 'three';
import {
  disposeBadgeTextures,
  getTolHeightTexture,
  getWindSpeedTexture,
  liftColorHexFor,
  overlayColor,
  TERRAIN_EXAG,
  updateTolBadgesForCamera,
  updateWindBadgesForCamera,
  type TolBadgeEntry,
  type WindBadgeEntry
} from './badges.ts';
import type { Route3DFormat, Route3DLandmark, Route3DSample, Route3DTurnpoint } from './contract.ts';
import { hasLightning, interpolateSample, sampleWindAtAltitude, type ThermalColumnSpec } from './track.ts';
import { pushWindArrowQuads, type ToLocalFn } from './wind-field.ts';

const TOL_VERTEX_SHADER = /* glsl */ `
  varying vec2 vLocalXZ;
  varying vec3 vWorldPos;
  void main() {
    vLocalXZ = position.xz;
    vec4 wp = modelMatrix * vec4(position, 1.0);
    vWorldPos = wp.xyz;
    gl_Position = projectionMatrix * viewMatrix * wp;
  }
`;

const TOL_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uOpacity;
  varying vec2 vLocalXZ;
  varying vec3 vWorldPos;
  void main() {
    float r = length(vLocalXZ);
    if (r > 1.0) discard;
    float fw = max(fwidth(r), 0.008);
    vec3 viewDir = normalize(cameraPosition - vWorldPos);
    float grazing = 1.0 - abs(viewDir.y);

    float ang = atan(vLocalXZ.y, vLocalXZ.x);
    float notch = pow(max(0.0, cos(ang * 4.0)), 6.0);

    float ringHalfW = 0.044 + grazing * 0.034;
    float outerRing = 1.0 - smoothstep(ringHalfW - fw, ringHalfW + fw, abs(r - 0.87));

    float innerHalfW = 0.015 + grazing * 0.014;
    float innerRing = 1.0 - smoothstep(innerHalfW - fw, innerHalfW + fw, abs(r - 0.58));

    float inside = smoothstep(0.89, 0.84, r);
    float radialFill = inside * (0.04 + 0.24 * pow(clamp(r / 0.87, 0.0, 1.0), 2.5));

    float outerGlow = exp(-pow(max(0.0, r - 0.87) / 0.055, 2.0)) * smoothstep(1.0, 0.93, r) * 0.42;
    float centerDot = (1.0 - smoothstep(0.034, 0.054, r)) * 0.78;

    float a = uOpacity * clamp(
      outerRing * (0.86 + 0.14 * notch) +
      innerRing * 0.36 +
      radialFill +
      outerGlow +
      centerDot * 0.7,
      0.0,
      0.95
    );
    if (a < 0.01) discard;
    vec3 col = mix(uColor, vec3(1.0), outerRing * (0.26 + 0.28 * notch) + centerDot * 0.45);
    gl_FragColor = vec4(col, a);
    #include <colorspace_fragment>
  }
`;

/** Playback moves the top every frame; its label steps by this, m. */
const LABEL_STEP_M = 25;
/** A forecast top without a usable climb. */
const NO_CLIMB_HEX = '#cbd5e1';

let sharedCircleGeo: THREE.PlaneGeometry | null = null;
const pooledTolMaterials = new Map<string, THREE.ShaderMaterial>();

/** Releases pooled TOL geometry & shaders when the last 3D viewer unmounts so no WebGLRenderer stays pinned. */
export function disposeSharedLiftCaches(): void {
  sharedCircleGeo?.dispose();
  sharedCircleGeo = null;
  for (const mat of pooledTolMaterials.values()) mat.dispose();
  pooledTolMaterials.clear();
  disposeBadgeTextures();
}

function getSharedCircleGeo(): THREE.PlaneGeometry {
  if (!sharedCircleGeo) {
    sharedCircleGeo = new THREE.PlaneGeometry(2, 2);
    sharedCircleGeo.rotateX(-Math.PI / 2);
    sharedCircleGeo.userData['shared'] = true;
  }
  return sharedCircleGeo;
}

function createDynamicTolCircleMaterial(color: THREE.Color, opacity: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uColor: { value: color.clone() },
      uOpacity: { value: opacity }
    },
    vertexShader: TOL_VERTEX_SHADER,
    fragmentShader: TOL_FRAGMENT_SHADER
  });
}

/** Shared pooled TOL circle material keyed by `(hex, opacity)` -> ZERO shader recompilations across route rebuilds! */
function getPooledTolCircleMaterial(hex: string, opacity: number): THREE.ShaderMaterial {
  const key = `${hex}|${opacity.toFixed(2)}`;
  let mat = pooledTolMaterials.get(key);
  if (!mat) {
    mat = createDynamicTolCircleMaterial(overlayColor(hex), opacity);
    mat.userData['shared'] = true;
    pooledTolMaterials.set(key, mat);
  }
  return mat;
}

export interface LiftEnvelopeVisual {
  readonly group: THREE.Group;
  updateForCamera(camera: THREE.PerspectiveCamera): void;
}

/**
 * Full-route Top-of-Lift visualization (Launch → Turnpoints → Goal & nearby peaks/launches):
 * Active-character horizontal TOL circles + rim altitude badges + hairline stems + dashed TOL ceiling rail,
 * drawn only where the forecast has a top, grey where its climb is too weak to use.
 */
export function buildLiftEnvelopeGroup(
  samples: readonly Route3DSample[],
  thermals: readonly ThermalColumnSpec[],
  turnpoints: readonly Route3DTurnpoint[],
  landmarks: readonly Route3DLandmark[],
  totalMetres: number,
  toLocal: ToLocalFn,
  format: Route3DFormat
): LiftEnvelopeVisual {
  const group = new THREE.Group();
  const badges: TolBadgeEntry[] = [];
  if (samples.length < 2) return { group, updateForCamera() {} };

  const steps = Math.max(24, Math.min(140, Math.round(totalMetres / 900)));
  const railPts: number[] = [];
  const railCol: number[] = [];
  let prev: { readonly p: THREE.Vector3; readonly col: THREE.Color } | null = null;
  for (let i = 0; i <= steps; i++) {
    const s = interpolateSample(samples, (i / steps) * totalMetres);
    const hex = liftColorHexFor(s.climbMps) ?? NO_CLIMB_HEX;
    const next = s.topM !== null && s.topM > s.groundM + 100 ? { p: toLocal(s.lat, s.lon, Math.max(s.groundM + 80, s.topM)), col: overlayColor(hex) } : null;
    if (prev && next) {
      railPts.push(prev.p.x, prev.p.y, prev.p.z, next.p.x, next.p.y, next.p.z);
      railCol.push(prev.col.r, prev.col.g, prev.col.b, next.col.r, next.col.g, next.col.b);
    }
    prev = next;
  }
  const railGeo = new THREE.BufferGeometry();
  railGeo.setAttribute('position', new THREE.Float32BufferAttribute(railPts, 3));
  railGeo.setAttribute('color', new THREE.Float32BufferAttribute(railCol, 3));
  const railLine = new THREE.LineSegments(
    railGeo,
    new THREE.LineDashedMaterial({ vertexColors: true, dashSize: 300, gapSize: 180, transparent: true, opacity: 0.78, depthWrite: false })
  );
  railLine.computeLineDistances();
  group.add(railLine);

  const circleGeo = getSharedCircleGeo();
  const stemPts: number[] = [];
  const stemCol: number[] = [];
  const placed: Array<{ x: number; y: number; z: number }> = [];

  const addCircle = (
    lat: number,
    lon: number,
    groundM: number,
    topM: number | null,
    climbMps: number | null,
    radiusM: number,
    opacity: number,
    priority: number
  ) => {
    const hex = liftColorHexFor(climbMps) ?? NO_CLIMB_HEX;
    if (topM === null || topM <= groundM + 100) return;
    const base = toLocal(lat, lon, groundM);
    const topY = topM * TERRAIN_EXAG;
    if (placed.some(p => Math.hypot(p.x - base.x, p.z - base.z) < 1400 && Math.abs(p.y - topY) < 420)) return;
    placed.push({ x: base.x, y: topY, z: base.z });
    const col = overlayColor(hex);

    const circle = new THREE.Mesh(circleGeo, getPooledTolCircleMaterial(hex, opacity));
    circle.scale.set(radiusM, 1, radiusM);
    circle.position.set(base.x, topY, base.z);
    group.add(circle);

    stemPts.push(base.x, base.y, base.z, base.x, topY, base.z);
    stemCol.push(col.r, col.g, col.b, col.r, col.g, col.b);

    const tex = getTolHeightTexture(format.top(topM, groundM), hex);
    if (tex) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true, depthWrite: false, opacity: 0.9 });
      const sprite = new THREE.Sprite(mat);
      sprite.renderOrder = 11;
      sprite.userData['active'] = true;
      group.add(sprite);
      badges.push({ sprite, mat, anchorX: base.x, anchorY: topY, anchorZ: base.z, radiusM, priority });
    }
  };

  const stationMetres: number[] = [];
  const targetStations = Math.max(6, Math.min(13, Math.round(totalMetres / 10_000) + 2));
  for (const tp of turnpoints) stationMetres.push(tp.metres);
  for (let i = 1; i < targetStations; i++) {
    const m = (i / targetStations) * totalMetres;
    if (stationMetres.every(ex => Math.abs(ex - m) > totalMetres / (targetStations * 1.8))) stationMetres.push(m);
  }
  stationMetres.sort((a, b) => a - b);

  for (const m of stationMetres) {
    const isEndpoint = m <= 50 || m >= totalMetres - 50;
    let bestTh: ThermalColumnSpec | null = null;
    if (!isEndpoint) {
      let bestDist = 2800;
      for (const th of thermals) {
        const d = Math.abs(th.metres - m);
        if (d < bestDist) {
          bestDist = d;
          bestTh = th;
        }
      }
    }
    if (bestTh) {
      addCircle(bestTh.lat, bestTh.lon, bestTh.groundM, bestTh.topM, bestTh.climbMps, 340 + Math.min(180, (bestTh.climbMps ?? 0) * 65), 0.86, 90);
    } else {
      const s = interpolateSample(samples, m);
      addCircle(s.lat, s.lon, s.groundM, s.topM, s.climbMps, 330 + Math.min(170, Math.max(0, s.climbMps ?? 0) * 65), 0.86, isEndpoint ? 100 : 85);
    }
  }

  for (const lm of landmarks) {
    if (lm.kind !== 'peak' && lm.kind !== 'launch') continue;
    const topM = lm.topM ?? null;
    const climbMps = lm.climbMps ?? null;
    if (topM === null || topM <= lm.elevM + 140) continue;
    addCircle(lm.lat, lm.lon, lm.elevM, topM, climbMps, lm.kind === 'launch' ? 320 : 280, 0.76, lm.kind === 'launch' ? 70 : 50);
  }

  badges.sort((a, b) => b.priority - a.priority);

  if (stemPts.length > 0) {
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.Float32BufferAttribute(stemPts, 3));
    sGeo.setAttribute('color', new THREE.Float32BufferAttribute(stemCol, 3));
    group.add(new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.34, depthWrite: false })));
  }

  return {
    group,
    updateForCamera(camera) {
      if (!group.visible) return;
      updateTolBadgesForCamera(badges, camera, 30_000);
    }
  };
}

/** Height of a storm mark over its station, m. */
export const STORM_AGL_M = 900;
/** A bolt over a station with a forecast thunderstorm, the same size at any distance. */
export function buildStormMark(): THREE.Sprite {
  const sprite = new THREE.Sprite(
    new THREE.SpriteMaterial({ map: getWindSpeedTexture('⚡', '#facc15'), transparent: true, depthTest: false, depthWrite: false, sizeAttenuation: false })
  );
  sprite.scale.set(0.09, 0.045, 1);
  sprite.renderOrder = 12;
  return sprite;
}

/** Subtle horizontal active-character TOL circles + rim height badges over nearby launches & peaks in basin mode. */
export function buildNearbyPeakCircles(
  landmarks: readonly Route3DLandmark[],
  toLocal: ToLocalFn,
  format: Route3DFormat
): LiftEnvelopeVisual {
  const group = new THREE.Group();
  const badges: TolBadgeEntry[] = [];
  const circleGeo = getSharedCircleGeo();
  const stemPts: number[] = [];
  const stemCol: number[] = [];
  const placed: Array<{ x: number; z: number }> = [{ x: 0, z: 0 }];

  for (const lm of landmarks) {
    if (lm.kind !== 'peak' && lm.kind !== 'launch') continue;
    const topM = lm.topM ?? null;
    const climbMps = lm.climbMps ?? null;
    const hex = liftColorHexFor(climbMps) ?? NO_CLIMB_HEX;
    if (topM === null || topM <= lm.elevM + 140) continue;
    const base = toLocal(lm.lat, lm.lon, lm.elevM);
    if (placed.some(p => Math.hypot(p.x - base.x, p.z - base.z) < 1600)) continue;
    placed.push({ x: base.x, z: base.z });

    const radiusM = lm.kind === 'launch' ? 280 : 240;
    const topY = topM * TERRAIN_EXAG;
    const col = overlayColor(hex);

    const circle = new THREE.Mesh(circleGeo, getPooledTolCircleMaterial(hex, 0.72));
    circle.scale.set(radiusM, 1, radiusM);
    circle.position.set(base.x, topY, base.z);
    group.add(circle);

    stemPts.push(base.x, base.y, base.z, base.x, topY, base.z);
    stemCol.push(col.r, col.g, col.b, col.r, col.g, col.b);

    const tex = getTolHeightTexture(format.top(topM, lm.elevM), hex);
    if (tex) {
      const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true, depthWrite: false, opacity: 0.86 });
      const sprite = new THREE.Sprite(mat);
      sprite.renderOrder = 11;
      sprite.userData['active'] = true;
      group.add(sprite);
      badges.push({ sprite, mat, anchorX: base.x, anchorY: topY, anchorZ: base.z, radiusM, priority: lm.kind === 'launch' ? 70 : 50 });
    }
  }

  if (stemPts.length > 0) {
    const sGeo = new THREE.BufferGeometry();
    sGeo.setAttribute('position', new THREE.Float32BufferAttribute(stemPts, 3));
    sGeo.setAttribute('color', new THREE.Float32BufferAttribute(stemCol, 3));
    group.add(new THREE.LineSegments(sGeo, new THREE.LineBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.28, depthWrite: false })));
  }
  return {
    group,
    updateForCamera(camera) {
      if (!group.visible) return;
      updateTolBadgesForCamera(badges, camera, 24_000);
    }
  };
}

export interface PointColumnVisual {
  readonly group: THREE.Group;
  update(sample: Route3DSample, groundM: number): void;
  updateForCamera(camera: THREE.PerspectiveCamera): void;
}

/** Vertical sounding mast with stacked altitude wind arrows, a TOL circle where the forecast has a top, and a cloud base ring. */
export function buildPointColumnVisual(lat: number, lon: number, toLocal: ToLocalFn, format: Route3DFormat): PointColumnVisual {
  const group = new THREE.Group();
  const base = toLocal(lat, lon, 0);
  group.position.set(base.x, 0, base.z);

  const mastGeo = new THREE.BufferGeometry();
  mastGeo.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 0, 1000, 0], 3));
  group.add(new THREE.Line(mastGeo, new THREE.LineBasicMaterial({ color: 0xf8fafc, transparent: true, opacity: 0.48, depthWrite: false })));

  const tolCircleMat = createDynamicTolCircleMaterial(overlayColor('#22c55e'), 0.9);
  const tolCircle = new THREE.Mesh(getSharedCircleGeo(), tolCircleMat);
  group.add(tolCircle);

  const tolBadgeMat = new THREE.SpriteMaterial({ transparent: true, depthTest: true, depthWrite: false, opacity: 0.92 });
  const tolBadgeSprite = new THREE.Sprite(tolBadgeMat);
  tolBadgeSprite.visible = false;
  tolBadgeSprite.renderOrder = 11;
  tolBadgeSprite.userData['active'] = false;
  group.add(tolBadgeSprite);
  const tolBadgeEntry: TolBadgeEntry = {
    sprite: tolBadgeSprite,
    mat: tolBadgeMat,
    anchorX: 0,
    anchorY: 0,
    anchorZ: 0,
    radiusM: 300,
    priority: 100
  };

  const lclRing = new THREE.Mesh(
    new THREE.RingGeometry(320, 342, 48),
    new THREE.MeshBasicMaterial({ color: overlayColor(0xf8fafc), side: THREE.DoubleSide, transparent: true, opacity: 0.62, depthWrite: false })
  );
  lclRing.rotation.x = -Math.PI / 2;
  group.add(lclRing);

  const MAX_ARROWS = 10;
  const arrowGeo = new THREE.BufferGeometry();
  arrowGeo.setAttribute('position', new THREE.Float32BufferAttribute(new Float32Array(MAX_ARROWS * 18 * 3), 3));
  arrowGeo.setAttribute('color', new THREE.Float32BufferAttribute(new Float32Array(MAX_ARROWS * 18 * 3), 3));
  arrowGeo.setDrawRange(0, 0);
  const arrowMesh = new THREE.Mesh(
    arrowGeo,
    new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.88, depthWrite: false, side: THREE.DoubleSide })
  );
  arrowMesh.frustumCulled = false;
  group.add(arrowMesh);

  const badges: WindBadgeEntry[] = [];
  for (let i = 0; i < MAX_ARROWS; i++) {
    const mat = new THREE.SpriteMaterial({ transparent: true, depthTest: true, depthWrite: false, opacity: 0.92 });
    const sprite = new THREE.Sprite(mat);
    sprite.visible = false;
    sprite.renderOrder = 10;
    sprite.userData['active'] = false;
    group.add(sprite);
    badges.push({ sprite, mat, levelIndex: i, stepM: 420 });
  }

  const storm = buildStormMark();
  group.add(storm);

  const pin = new THREE.Mesh(new THREE.OctahedronGeometry(44, 0), new THREE.MeshBasicMaterial({ color: overlayColor(0xf97316) }));
  group.add(pin);

  let lastKey = '';

  return {
    group,
    update(s, groundM) {
      // Skip redundant GPU buffer uploads when paused at the exact same hour & ground elevation!
      const key = `${s.timeMs}|${Math.round(groundM)}|${s.topM === null ? '' : Math.round(s.topM)}`;
      if (key === lastKey) return;
      lastKey = key;

      const gY = groundM * TERRAIN_EXAG;
      const lclY = s.lclM === null ? null : s.lclM * TERRAIN_EXAG;
      const liftHex = liftColorHexFor(s.climbMps) ?? NO_CLIMB_HEX;
      const topM = s.topM !== null && s.topM > groundM + 120 / TERRAIN_EXAG ? s.topM : null;

      const mastTopM = Math.max(groundM + 1100, (s.topM ?? groundM) + 350);
      const pos = mastGeo.getAttribute('position') as THREE.BufferAttribute;
      pos.setXYZ(0, 0, gY, 0);
      pos.setXYZ(1, 0, Math.max(mastTopM * TERRAIN_EXAG, lclY ?? 0), 0);
      pos.needsUpdate = true;

      pin.position.y = gY + 55;
      storm.visible = hasLightning(s);
      storm.position.y = gY + STORM_AGL_M;

      tolCircle.visible = topM !== null;
      if (topM !== null) {
        const topY = topM * TERRAIN_EXAG;
        const rad = 285 + Math.min(125, Math.max(0, s.climbMps ?? 0) * 45);
        tolCircle.scale.set(rad, 1, rad);
        tolCircle.position.y = topY;
        (tolCircleMat.uniforms['uColor']!.value as THREE.Color).set(liftHex);

        const tex = getTolHeightTexture(format.top(Math.round(topM / LABEL_STEP_M) * LABEL_STEP_M, groundM), liftHex);
        if (tex) {
          if (tolBadgeMat.map !== tex) {
            tolBadgeMat.map = tex;
            tolBadgeMat.needsUpdate = true;
          }
          tolBadgeEntry.anchorY = topY;
          tolBadgeEntry.radiusM = rad;
          tolBadgeSprite.userData['active'] = true;
        } else {
          tolBadgeSprite.userData['active'] = false;
          tolBadgeSprite.visible = false;
        }
      } else {
        tolBadgeSprite.userData['active'] = false;
        tolBadgeSprite.visible = false;
      }

      lclRing.visible = s.lclM !== null && s.lclM > groundM + 100 && s.lclM < 7500;
      lclRing.position.y = lclY ?? gY;

      const stepM = mastTopM - groundM > 2200 ? 520 : 400;
      const aPos: number[] = [];
      const aCol: number[] = [];
      let count = 0;
      for (let z = groundM + 120; z <= mastTopM && count < MAX_ARROWS; z += stepM) {
        const wind = sampleWindAtAltitude(s, z);
        const placed = wind && pushWindArrowQuads(aPos, aCol, 0, z * TERRAIN_EXAG, 0, wind[0], wind[1], 0.95, format.windColour);
        const entry = badges[count]!;
        if (placed) {
          const tex = getWindSpeedTexture(format.wind(placed.spdMps), format.windColour(placed.spdMps));
          if (tex) {
            if (entry.mat.map !== tex) {
              entry.mat.map = tex;
              entry.mat.needsUpdate = true;
            }
            entry.sprite.position.set(placed.midX, placed.midY, placed.midZ);
            entry.sprite.userData['active'] = true;
            entry.stepM = stepM;
          } else {
            entry.sprite.userData['active'] = false;
            entry.sprite.visible = false;
          }
        } else {
          entry.sprite.userData['active'] = false;
          entry.sprite.visible = false;
        }
        count++;
      }
      for (let i = count; i < MAX_ARROWS; i++) {
        badges[i]!.sprite.userData['active'] = false;
        badges[i]!.sprite.visible = false;
      }

      const pArr = arrowGeo.getAttribute('position') as THREE.BufferAttribute;
      const cArr = arrowGeo.getAttribute('color') as THREE.BufferAttribute;
      (pArr.array as Float32Array).set(aPos);
      (cArr.array as Float32Array).set(aCol);
      pArr.needsUpdate = true;
      cArr.needsUpdate = true;
      arrowGeo.setDrawRange(0, aPos.length / 3);
    },
    updateForCamera(camera) {
      updateWindBadgesForCamera(badges, camera, 24_000);
      updateTolBadgesForCamera([tolBadgeEntry], camera, 24_000);
    }
  };
}
