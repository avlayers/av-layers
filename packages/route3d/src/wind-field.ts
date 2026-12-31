/** Terrain-following GPU-animated surface wind streamlines & stacked multi-altitude 3D wind shear masts. */
import * as THREE from 'three';
import { KPH_PER_MPS } from '@av/contracts/units';
import {
  badgeWorldH,
  getWindSpeedTexture,
  overlayColor,
  TERRAIN_EXAG,
  updateWindBadgesForCamera,
  WIND_BADGE_PX,
  type WindBadgeEntry
} from './badges.ts';
import type { Route3DFormat, Route3DSample, Route3DTurnpoint } from './contract.ts';
import { interpolateSample, sampleWindAtAltitude } from './track.ts';

export type ToLocalFn = (lat: number, lon: number, altM: number) => THREE.Vector3;

interface WindSeed {
  readonly baseX: number;
  readonly baseZ: number;
  readonly targetAglM: number;
  readonly minAglM: number;
  readonly phase: number;
  readonly lenM: number;
  wx: number;
  wz: number;
  builtU: number;
  builtV: number;
  builtDemVer: number;
  hidden: boolean;
}

export interface WindSilkSystem {
  readonly group: THREE.Group;
  readonly mesh: THREE.Mesh;
  readonly geo: THREE.BufferGeometry;
  readonly mat: THREE.ShaderMaterial;
  markDemUpdated(): void;
  update(
    animTimeS: number,
    focusX: number,
    focusZ: number,
    groundAtLocal: (x: number, z: number) => number,
    sampleSurfaceAtLocal: (x: number, z: number, groundM: number, aglM: number) => readonly [number, number] | null,
    sampleEpoch?: number
  ): void;
  updateForCamera(camera: THREE.PerspectiveCamera, minOriginDistM?: number): void;
}

interface SurfaceBadgeSlot {
  readonly seedIdx: number;
  readonly sprite: THREE.Sprite;
  readonly mat: THREE.SpriteMaterial;
  active: boolean;
  x: number;
  y: number;
  z: number;
}

const tmpSurfPos = new THREE.Vector3();
const tmpSurfNdc = new THREE.Vector3();
const placedSurfBuf: Array<[number, number]> = [];

function wrapAround(base: number, center: number, halfSpan: number): number {
  const span = halfSpan * 2;
  return center + ((((base - center + halfSpan) % span) + span) % span) - halfSpan;
}

/**
 * World-anchored, GPU-animated terrain-following surface wind (240 aerodynamic curves + 16 sparse speed badges):
 * coloured by the host's wind scale like the 3D wind arrows. A seed without forecast wind is hidden.
 */
export function buildWindSilkSystem(format: Route3DFormat): WindSilkSystem {
  const group = new THREE.Group();
  const streamCount = 240;
  const SEGS = 18;
  const VPS = (SEGS + 1) * 2;
  const HALF_BOX = 13_500;
  const seeds: WindSeed[] = [];

  const gridSide = Math.ceil(Math.sqrt(streamCount));
  const cellM = (HALF_BOX * 2) / gridSide;
  for (let i = 0; i < streamCount; i++) {
    const gx = i % gridSide;
    const gz = Math.floor(i / gridSide);
    const jx = (((i * 73 + 19) % 97) / 97 - 0.5) * cellM * 0.78;
    const jz = (((i * 131 + 43) % 89) / 89 - 0.5) * cellM * 0.78;
    const isCrest = i % 5 === 0;
    seeds.push({
      baseX: -HALF_BOX + (gx + 0.5) * cellM + jx,
      baseZ: -HALF_BOX + (gz + 0.5) * cellM + jz,
      targetAglM: isCrest ? 115 + ((i * 23) % 45) : 64 + ((i * 17) % 28),
      minAglM: isCrest ? 78 : 44,
      phase: (i * 0.6180339887) % 1,
      lenM: isCrest ? 2100 + ((i * 197) % 600) : 1650 + ((i * 173) % 550),
      wx: Number.NaN,
      wz: Number.NaN,
      builtU: Number.NaN,
      builtV: Number.NaN,
      builtDemVer: -1,
      hidden: false
    });
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(streamCount * VPS * 3), 3));
  geo.setAttribute('aTangent', new THREE.BufferAttribute(new Float32Array(streamCount * VPS * 3), 3));
  geo.setAttribute('aSide', new THREE.BufferAttribute(new Float32Array(streamCount * VPS), 1));
  geo.setAttribute('aColor', new THREE.BufferAttribute(new Float32Array(streamCount * VPS * 3), 3));
  geo.setAttribute('aFlow', new THREE.BufferAttribute(new Float32Array(streamCount * VPS * 4), 4));
  const wIdx = new Uint32Array(streamCount * SEGS * 6);
  for (let s = 0; s < streamCount; s++) {
    const v0 = s * VPS;
    let ptr = s * SEGS * 6;
    for (let k = 0; k < SEGS; k++) {
      const b = v0 + k * 2;
      wIdx[ptr++] = b;
      wIdx[ptr++] = b + 2;
      wIdx[ptr++] = b + 1;
      wIdx[ptr++] = b + 1;
      wIdx[ptr++] = b + 2;
      wIdx[ptr++] = b + 3;
    }
  }
  geo.setIndex(new THREE.BufferAttribute(wIdx, 1));

  const mat = new THREE.ShaderMaterial({
    transparent: true,
    depthWrite: false,
    side: THREE.DoubleSide,
    uniforms: {
      uTime: { value: 0 },
      uFocusXZ: { value: new THREE.Vector2(0, 0) }
    },
    vertexShader: /* glsl */ `
      attribute vec3 aTangent;
      attribute float aSide;
      attribute vec3 aColor;
      attribute vec4 aFlow;
      varying vec3 vColor;
      varying vec4 vFlow;
      varying float vEdge;
      varying vec2 vWorldXZ;
      void main() {
        vColor = aColor;
        vFlow = aFlow;
        vEdge = sign(aSide);
        vec4 wp = modelMatrix * vec4(position, 1.0);
        vWorldXZ = wp.xz;
        vec3 toCam = normalize(cameraPosition - wp.xyz);
        vec3 perp = cross(toCam, aTangent);
        float lp = length(perp);
        perp = lp > 0.001 ? perp / lp : vec3(1.0, 0.0, 0.0);
        // A streak beside the camera narrows with distance, so it never fills the view.
        vec3 displaced = wp.xyz + perp * aSide * min(1.0, distance(cameraPosition, wp.xyz) / 3000.0);
        gl_Position = projectionMatrix * viewMatrix * vec4(displaced, 1.0);
      }
    `,
    fragmentShader: /* glsl */ `
      uniform float uTime;
      uniform vec2 uFocusXZ;
      varying vec3 vColor;
      varying vec4 vFlow;
      varying float vEdge;
      varying vec2 vWorldXZ;
      void main() {
        float arc = vFlow.x;
        float phase = vFlow.y;
        float spd = vFlow.z;
        float baseA = vFlow.w;

        float endFade = smoothstep(0.0, 0.14, arc) * smoothstep(1.0, 0.86, arc);
        float radFade = smoothstep(13200.0, 8600.0, length(vWorldXZ - uFocusXZ));
        float edgeFade = smoothstep(0.0, 0.76, 1.0 - vEdge * vEdge);

        float head = fract(uTime * spd + phase);
        float d = fract(head - arc);
        float pulse = exp(-d * 3.4) * smoothstep(0.0, 0.045, d);
        float flow = 0.14 + 0.86 * pulse;

        float a = baseA * endFade * radFade * edgeFade * flow;
        if (a < 0.012) discard;
        vec3 col = mix(vColor, vec3(1.0), pulse * 0.28);
        gl_FragColor = vec4(col, a);
        #include <colorspace_fragment>
      }
    `
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.frustumCulled = false;
  group.add(mesh);

  const badgeBySeed = new Map<number, SurfaceBadgeSlot>();
  const surfaceBadges: SurfaceBadgeSlot[] = [];
  for (let i = 3; i < streamCount; i += 15) {
    const sMat = new THREE.SpriteMaterial({ transparent: true, depthTest: true, depthWrite: false, opacity: 0.84 });
    const sprite = new THREE.Sprite(sMat);
    sprite.visible = false;
    sprite.renderOrder = 9;
    group.add(sprite);
    const slot: SurfaceBadgeSlot = { seedIdx: i, sprite, mat: sMat, active: false, x: 0, y: 0, z: 0 };
    badgeBySeed.set(i, slot);
    surfaceBadges.push(slot);
  }

  const colWhite = overlayColor('#ffffff');
  const tmpCol = new THREE.Color();

  const ptX = new Float32Array(SEGS + 1);
  const ptY = new Float32Array(SEGS + 1);
  const ptZ = new Float32Array(SEGS + 1);
  const rawGnd = new Float32Array(SEGS + 1);
  const smA = new Float32Array(SEGS + 1);
  const smB = new Float32Array(SEGS + 1);

  let demVersion = 0;
  let hasBuilt = false;
  let lastFocusX = Number.NaN;
  let lastFocusZ = Number.NaN;
  let lastDemVersion = -1;
  let lastSampleEpoch = Number.NaN;

  return {
    group,
    mesh,
    geo,
    mat,
    markDemUpdated() {
      demVersion++;
    },
    update(animTimeS, focusX, focusZ, groundAtLocal, sampleSurfaceAtLocal, sampleEpoch = 0) {
      (mat.uniforms['uTime']!.value as number) = animTimeS;
      (mat.uniforms['uFocusXZ']!.value as THREE.Vector2).set(focusX, focusZ);

      if (
        hasBuilt &&
        Math.abs(focusX - lastFocusX) < 1 &&
        Math.abs(focusZ - lastFocusZ) < 1 &&
        demVersion === lastDemVersion &&
        sampleEpoch === lastSampleEpoch
      ) {
        return;
      }

      const posArr = geo.getAttribute('position').array as Float32Array;
      const tanArr = geo.getAttribute('aTangent').array as Float32Array;
      const sideArr = geo.getAttribute('aSide').array as Float32Array;
      const colArr = geo.getAttribute('aColor').array as Float32Array;
      const flowArr = geo.getAttribute('aFlow').array as Float32Array;

      let dirty = false;

      for (let s = 0; s < seeds.length; s++) {
        const ws = seeds[s]!;
        const wx = wrapAround(ws.baseX, focusX, HALF_BOX);
        const wz = wrapAround(ws.baseZ, focusZ, HALF_BOX);
        const centerGndM = groundAtLocal(wx, wz);
        const field = sampleSurfaceAtLocal(wx, wz, centerGndM, ws.targetAglM);
        if (!field) {
          if (!ws.hidden) {
            ws.hidden = true;
            ws.builtU = Number.NaN;
            for (let v = s * VPS; v < (s + 1) * VPS; v++) flowArr[v * 4 + 3] = 0;
            const badge = badgeBySeed.get(s);
            if (badge) badge.active = false;
            dirty = true;
          }
          continue;
        }
        ws.hidden = false;
        const [fu, fv] = field;

        const posMoved = Math.abs(wx - ws.wx) > 1 || Math.abs(wz - ws.wz) > 1;
        const windChanged = !Number.isFinite(ws.builtU) || Math.hypot(fu - ws.builtU, fv - ws.builtV) > 0.4;
        const demChanged = ws.builtDemVer !== demVersion;

        if (!posMoved && !windChanged && !demChanged) continue;

        ws.wx = wx;
        ws.wz = wz;
        ws.builtU = fu;
        ws.builtV = fv;
        ws.builtDemVer = demVersion;
        dirty = true;

        const spd = Math.hypot(fu, fv);
        const mag = Math.max(0.35, spd);
        const dx = fu / mag;
        const dz = -fv / mag;
        const slen = ws.lenM * (0.72 + Math.min(0.65, spd / 14));
        const segLen = Math.max(10, slen / SEGS);

        for (let k = 0; k <= SEGS; k++) {
          const offset = (k / SEGS - 0.5) * slen;
          const sx = wx + dx * offset;
          const sz = wz + dz * offset;
          ptX[k] = sx;
          ptZ[k] = sz;
          const g = groundAtLocal(sx, sz);
          rawGnd[k] = g;
          smA[k] = g;
        }

        for (let pass = 0; pass < 3; pass++) {
          smB[0] = smA[0]!;
          smB[SEGS] = smA[SEGS]!;
          for (let k = 1; k < SEGS; k++) smB[k] = smA[k - 1]! * 0.25 + smA[k]! * 0.5 + smA[k + 1]! * 0.25;
          for (let k = 0; k <= SEGS; k++) smA[k] = smB[k]!;
        }
        for (let k = 0; k <= SEGS; k++) {
          ptY[k] = Math.max(rawGnd[k]! + ws.minAglM, smA[k]! + ws.targetAglM) * TERRAIN_EXAG;
        }

        const badge = badgeBySeed.get(s);
        if (badge) {
          if (spd >= 1.2) {
            const tex = getWindSpeedTexture(format.wind(spd), format.windColour(spd));
            if (tex) {
              if (badge.mat.map !== tex) {
                badge.mat.map = tex;
                badge.mat.needsUpdate = true;
              }
              const midK = SEGS >> 1;
              badge.x = ptX[midK]!;
              badge.y = ptY[midK]! + 26;
              badge.z = ptZ[midK]!;
              badge.sprite.position.set(badge.x, badge.y, badge.z);
              badge.active = true;
            } else {
              badge.active = false;
            }
          } else {
            badge.active = false;
          }
        }

        const vb = s * VPS;
        const isSurface = ws.targetAglM < 95;
        const baseW = isSurface ? 11.5 : 9.0;
        const baseAlpha = (isSurface ? 0.72 : 0.44) * Math.min(1, 0.38 + spd * 0.14);
        const speedCycles = 0.15 + Math.min(0.42, spd * 0.025);

        tmpCol.set(format.windColour(spd));

        const sr = tmpCol.r;
        const sg = tmpCol.g;
        const sb = tmpCol.b;

        for (let k = 0; k <= SEGS; k++) {
          const f = k / SEGS;
          const k0 = Math.max(0, k - 1);
          const k1 = Math.min(SEGS, k + 1);
          const tx = ptX[k1]! - ptX[k0]!;
          const ty = ptY[k1]! - ptY[k0]!;
          const tz = ptZ[k1]! - ptZ[k0]!;
          const tLen = Math.hypot(tx, ty, tz) || 1;
          const ntx = tx / tLen;
          const nty = ty / tLen;
          const ntz = tz / tLen;

          const slope = (smA[k1]! - smA[k0]!) / (Math.max(1, k1 - k0) * segLen);
          tmpCol.setRGB(sr, sg, sb).lerp(colWhite, THREE.MathUtils.smoothstep(slope, 0.1, 0.32) * 0.18);

          const w = baseW * (0.35 + 0.65 * Math.sin(f * Math.PI));
          const vl = vb + k * 2;
          const vr = vl + 1;

          posArr[vl * 3] = ptX[k]!; posArr[vl * 3 + 1] = ptY[k]!; posArr[vl * 3 + 2] = ptZ[k]!;
          tanArr[vl * 3] = ntx; tanArr[vl * 3 + 1] = nty; tanArr[vl * 3 + 2] = ntz;
          sideArr[vl] = -w;
          colArr[vl * 3] = tmpCol.r; colArr[vl * 3 + 1] = tmpCol.g; colArr[vl * 3 + 2] = tmpCol.b;
          flowArr[vl * 4] = f; flowArr[vl * 4 + 1] = ws.phase; flowArr[vl * 4 + 2] = speedCycles; flowArr[vl * 4 + 3] = baseAlpha;

          posArr[vr * 3] = ptX[k]!; posArr[vr * 3 + 1] = ptY[k]!; posArr[vr * 3 + 2] = ptZ[k]!;
          tanArr[vr * 3] = ntx; tanArr[vr * 3 + 1] = nty; tanArr[vr * 3 + 2] = ntz;
          sideArr[vr] = w;
          colArr[vr * 3] = tmpCol.r; colArr[vr * 3 + 1] = tmpCol.g; colArr[vr * 3 + 2] = tmpCol.b;
          flowArr[vr * 4] = f; flowArr[vr * 4 + 1] = ws.phase; flowArr[vr * 4 + 2] = speedCycles; flowArr[vr * 4 + 3] = baseAlpha;
        }
      }

      if (dirty) {
        geo.getAttribute('position').needsUpdate = true;
        geo.getAttribute('aTangent').needsUpdate = true;
        geo.getAttribute('aSide').needsUpdate = true;
        geo.getAttribute('aColor').needsUpdate = true;
        geo.getAttribute('aFlow').needsUpdate = true;
      }
      hasBuilt = true;
      lastFocusX = focusX;
      lastFocusZ = focusZ;
      lastDemVersion = demVersion;
      lastSampleEpoch = sampleEpoch;
    },
    updateForCamera(camera, minOriginDistM = 0) {
      if (!group.visible) return;
      const maxDistM = 14_500;
      const fadeStartM = 8_500;
      let placedLen = 0;
      for (const b of surfaceBadges) {
        if (!b.active || (minOriginDistM > 0 && Math.hypot(b.x, b.z) < minOriginDistM)) {
          b.sprite.visible = false;
          continue;
        }
        tmpSurfPos.set(b.x, b.y, b.z);
        const dist = camera.position.distanceTo(tmpSurfPos);
        if (dist > maxDistM || dist < 420) {
          b.sprite.visible = false;
          continue;
        }
        tmpSurfNdc.copy(tmpSurfPos).project(camera);
        if (tmpSurfNdc.z < -1 || tmpSurfNdc.z > 1 || Math.abs(tmpSurfNdc.x) > 0.94 || Math.abs(tmpSurfNdc.y) > 0.9) {
          b.sprite.visible = false;
          continue;
        }
        let blocked = false;
        for (let i = 0; i < placedLen; i++) {
          const p = placedSurfBuf[i]!;
          if (Math.abs(p[0] - tmpSurfNdc.x) < 0.16 && Math.abs(p[1] - tmpSurfNdc.y) < 0.085) {
            blocked = true;
            break;
          }
        }
        if (blocked) {
          b.sprite.visible = false;
          continue;
        }
        if (placedLen < placedSurfBuf.length) {
          placedSurfBuf[placedLen]![0] = tmpSurfNdc.x;
          placedSurfBuf[placedLen]![1] = tmpSurfNdc.y;
        } else {
          placedSurfBuf.push([tmpSurfNdc.x, tmpSurfNdc.y]);
        }
        placedLen++;
        b.sprite.visible = true;
        const worldH = badgeWorldH(camera, dist, WIND_BADGE_PX);
        b.sprite.scale.set(worldH * 2.0, worldH, 1);
        const fade = dist <= fadeStartM ? 1 : Math.max(0, 1 - (dist - fadeStartM) / (maxDistM - fadeStartM));
        b.mat.opacity = 0.84 * fade;
      }
    }
  };
}

interface PlacedWindArrow {
  readonly midX: number;
  readonly midY: number;
  readonly midZ: number;
  readonly spdMps: number;
}

/** Pushes one crossed-vane 3D wind arrow (horizontal + vertical fin readable at any pitch) and returns shaft midpoint. */
export function pushWindArrowQuads(
  pos: number[],
  col: number[],
  cx: number,
  cy: number,
  cz: number,
  u: number,
  v: number,
  scaleFactor: number,
  colourOf: (mps: number) => string
): PlacedWindArrow | null {
  const spd = Math.hypot(u, v);
  if (spd < 0.6) return null;
  const dx = u / spd;
  const dz = -v / spd;
  const px = -dz;
  const pz = dx;
  const kmh = spd * KPH_PER_MPS;
  const color = overlayColor(colourOf(spd));
  const len = (240 + Math.min(680, kmh * 15)) * scaleFactor;
  const headLen = Math.min(180 * scaleFactor, len * 0.34);
  const shaftW = (14 + Math.min(16, kmh * 0.38)) * scaleFactor;
  const headW = shaftW * 2.55;
  const finH = shaftW * 0.85;

  const xNeck = cx + dx * (len - headLen);
  const zNeck = cz + dz * (len - headLen);
  const xTip = cx + dx * len;
  const zTip = cz + dz * len;

  const pushTri3 = (
    ax: number, ay: number, az: number,
    bx: number, by: number, bz: number,
    cx2: number, cy2: number, cz2: number
  ) => {
    pos.push(ax, ay, az, bx, by, bz, cx2, cy2, cz2);
    col.push(color.r, color.g, color.b, color.r, color.g, color.b, color.r, color.g, color.b);
  };

  pushTri3(cx - px * shaftW * 0.65, cy, cz - pz * shaftW * 0.65, cx + px * shaftW * 0.65, cy, cz + pz * shaftW * 0.65, xNeck + px * shaftW, cy, zNeck + pz * shaftW);
  pushTri3(cx - px * shaftW * 0.65, cy, cz - pz * shaftW * 0.65, xNeck + px * shaftW, cy, zNeck + pz * shaftW, xNeck - px * shaftW, cy, zNeck - pz * shaftW);
  pushTri3(xNeck - px * headW, cy, zNeck - pz * headW, xNeck + px * headW, cy, zNeck + pz * headW, xTip, cy, zTip);

  pushTri3(cx, cy - finH * 0.65, cz, cx, cy + finH * 0.65, cz, xNeck, cy + finH, zNeck);
  pushTri3(cx, cy - finH * 0.65, cz, xNeck, cy + finH, zNeck, xNeck, cy - finH, zNeck);
  pushTri3(xNeck, cy - finH * 2.1, zNeck, xNeck, cy + finH * 2.1, zNeck, xTip, cy, zTip);

  return {
    midX: cx + dx * (len * 0.44),
    midY: cy,
    midZ: cz + dz * (len * 0.44),
    spdMps: spd
  };
}

export interface WindArrowsVisual {
  readonly group: THREE.Group;
  updateForCamera(camera: THREE.PerspectiveCamera): void;
}

/** Stacked multi-altitude 3D Wind Shear Masts along the route & turnpoints with embedded speed readouts. */
export function buildRouteWindArrows(
  samples: readonly Route3DSample[],
  turnpoints: readonly Route3DTurnpoint[],
  totalMetres: number,
  toLocal: ToLocalFn,
  format: Route3DFormat
): WindArrowsVisual {
  const group = new THREE.Group();
  const badges: WindBadgeEntry[] = [];
  if (samples.length < 2) return { group, updateForCamera() {} };

  const stations: number[] = [];
  const minGap = Math.max(4500, totalMetres / 8);
  for (const tp of turnpoints) {
    if (stations.every(m => Math.abs(m - tp.metres) >= minGap * 0.55)) stations.push(tp.metres);
  }
  const fillSteps = Math.max(3, Math.min(7, Math.round(totalMetres / 10_000)));
  for (let i = 1; i < fillSteps; i++) {
    const m = (i / fillSteps) * totalMetres;
    if (stations.every(ex => Math.abs(ex - m) >= minGap * 0.65)) stations.push(m);
  }
  stations.sort((a, b) => a - b);

  const arrowPos: number[] = [];
  const arrowCol: number[] = [];
  const mastPts: number[] = [];

  for (const m of stations.slice(0, 9)) {
    const s = interpolateSample(samples, m);
    const footM = s.groundM + 80;
    const ceilingM = Math.max(footM + 1100, Math.max(s.topM ?? s.altM, s.altM) + 320);
    const stepM = ceilingM - footM > 2200 ? 550 : 420;
    const pFoot = toLocal(s.lat, s.lon, s.groundM);
    const pTop = toLocal(s.lat, s.lon, ceilingM);
    mastPts.push(pFoot.x, pFoot.y, pFoot.z, pTop.x, pTop.y, pTop.z);

    let levelIdx = 0;
    for (let z = footM + 140; z <= ceilingM; z += stepM) {
      const wind = sampleWindAtAltitude(s, z);
      const p = toLocal(s.lat, s.lon, z);
      const placed = wind && pushWindArrowQuads(arrowPos, arrowCol, p.x, p.y, p.z, wind[0], wind[1], 1.0, format.windColour);
      if (placed) {
        const tex = getWindSpeedTexture(format.wind(placed.spdMps), format.windColour(placed.spdMps));
        if (tex) {
          const mat = new THREE.SpriteMaterial({ map: tex, transparent: true, depthTest: true, depthWrite: false, opacity: 0.92 });
          const sprite = new THREE.Sprite(mat);
          sprite.position.set(placed.midX, placed.midY, placed.midZ);
          sprite.renderOrder = 10;
          sprite.userData['active'] = true;
          group.add(sprite);
          badges.push({ sprite, mat, levelIndex: levelIdx, stepM });
        }
      }
      levelIdx++;
    }
  }

  if (mastPts.length > 0) {
    const mGeo = new THREE.BufferGeometry();
    mGeo.setAttribute('position', new THREE.Float32BufferAttribute(mastPts, 3));
    group.add(new THREE.LineSegments(mGeo, new THREE.LineBasicMaterial({ color: 0xe2e8f0, transparent: true, opacity: 0.28, depthWrite: false })));
  }
  if (arrowPos.length > 0) {
    const aGeo = new THREE.BufferGeometry();
    aGeo.setAttribute('position', new THREE.Float32BufferAttribute(arrowPos, 3));
    aGeo.setAttribute('color', new THREE.Float32BufferAttribute(arrowCol, 3));
    group.add(
      new THREE.Mesh(
        aGeo,
        new THREE.MeshBasicMaterial({ vertexColors: true, transparent: true, opacity: 0.84, depthWrite: false, side: THREE.DoubleSide })
      )
    );
  }
  return {
    group,
    updateForCamera(camera) {
      if (!group.visible) return;
      updateWindBadgesForCamera(badges, camera, 28_000);
    }
  };
}
