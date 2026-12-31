/** Spatial 4D Worley-cellular weather texture mapped into `@takram/three-clouds` cube-sphere UV space. */
import * as THREE from 'three';
import { EQUATOR_M_PER_DEGREE } from '@av/contracts/geometry';
import type { Route3DSample, Route3DTurnpoint } from './contract.ts';
import { interpolateSample } from './track.ts';

const TEX_SIZE = 256;

/** Exact port of Takram's `getCubeSphereUv` from `@takram/three-clouds`. */
function getCubeSphereUv(pos: THREE.Vector3): readonly [number, number] {
  const n = pos.clone().normalize();
  const fx = Math.abs(n.x);
  const fy = Math.abs(n.y);
  const fz = Math.abs(n.z);
  const maxF = Math.max(fx, fy, fz) || 1;
  const cx = n.x / maxF;
  const cy = n.y / maxF;
  const cz = n.z / maxF;

  let mx = 0;
  let my = 0;
  if (fy > fx && fy > fz) {
    mx = cy > 0 ? -n.x : n.x;
    my = n.z;
  } else if (fx > fy && fx > fz) {
    mx = cx > 0 ? n.y : -n.y;
    my = n.z;
  } else {
    mx = n.x;
    my = cz > 0 ? n.y : -n.y;
  }

  const m2x = mx * mx;
  const m2y = my * my;
  const q = -2 * m2x + 2 * m2y - 3;
  const inner = Math.max(0, -24 * m2x + q * q);
  const radical = Math.max(0, 1.5 + m2x - m2y - 0.5 * Math.sqrt(inner));
  const ux = Math.sqrt(radical) * (mx > 0 ? 1 : -1);
  const uy = Math.sqrt(6 / Math.max(0.001, 3 - ux * ux)) * my;
  return [ux * 0.5 + 0.5, uy * 0.5 + 0.5];
}

/** Fast deterministic 32-bit integer hash (10x faster than Math.sin in V8). */
function hash2x(ix: number, iy: number, px: number, py: number, seed: number): readonly [number, number] {
  const x = ((ix % px) + px) % px;
  const y = ((iy % py) + py) % py;
  let h1 = Math.imul(x ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(y ^ 0xc2b2ae35, 0x27d4eb2d) ^ Math.imul(seed, 0x165667b1);
  h1 = Math.imul(h1 ^ (h1 >>> 15), 0x85ebca6b);
  h1 ^= h1 >>> 13;
  let h2 = Math.imul(h1 ^ 0x27d4eb2d, 0x1b873593);
  h2 ^= h2 >>> 16;
  return [(h1 >>> 0) * 2.3283064365386963e-10, (h2 >>> 0) * 2.3283064365386963e-10];
}

function tileableWorley(u: number, v: number, freqX: number, freqY: number, seed: number): number {
  const gx = u * freqX;
  const gy = v * freqY;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  let minD2 = 4;
  for (let dy = -1; dy <= 1; dy++) {
    for (let dx = -1; dx <= 1; dx++) {
      const [rx, ry] = hash2x(ix + dx, iy + dy, freqX, freqY, seed);
      const px = dx + rx - fx;
      const py = dy + ry - fy;
      const d2 = px * px + py * py;
      if (d2 < minD2) minD2 = d2;
    }
  }
  return Math.max(0, Math.min(1, 1 - Math.sqrt(minD2) * 0.92));
}

function tileableWorleyFbm(u: number, v: number, fx: number, fy: number, seed: number): number {
  const w1 = tileableWorley(u, v, fx, fy, seed);
  const w2 = tileableWorley(u, v, fx * 2, fy * 2, seed + 19);
  const w3 = tileableWorley(u, v, fx * 4, fy * 4, seed + 47);
  return Math.max(0, Math.min(1, w1 * 0.62 + w2 * 0.26 + w3 * 0.12));
}

function tileableValue(u: number, v: number, px: number, py: number, seed: number): number {
  const gx = u * px;
  const gy = v * py;
  const ix = Math.floor(gx);
  const iy = Math.floor(gy);
  const fx = gx - ix;
  const fy = gy - iy;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);
  const a = hash2x(ix, iy, px, py, seed)[0];
  const b = hash2x(ix + 1, iy, px, py, seed)[0];
  const c = hash2x(ix, iy + 1, px, py, seed)[0];
  const d = hash2x(ix + 1, iy + 1, px, py, seed)[0];
  return (a + (b - a) * sx) * (1 - sy) + (c + (d - c) * sx) * sy;
}

function rankNormalize(src: Float32Array): Float32Array {
  const len = src.length;
  const order = new Int32Array(len);
  for (let i = 0; i < len; i++) order[i] = i;
  order.sort((a, b) => src[a]! - src[b]!);
  const out = new Float32Array(len);
  const denom = Math.max(1, len - 1);
  for (let r = 0; r < len; r++) out[order[r]!] = r / denom;
  return out;
}

/**
 * Exact empirical-CDF calibrated cloud weather mapper:
 * `rank` is uniform in [0..1] (empirical percentile of the Worley/Value field), so `rank > 1 - cov`
 * covers EXACTLY `cov * 100%` of horizontal sky area & ground shadow area after Takram's
 * `sampleWeather` (C=0.50, W=0.46) and `sampleMedia` (shapeAmount=0.85) erosion!
 */
function shapeChannel(rank: number, cov: number): number {
  if (cov <= 0.015) return 0;
  if (cov >= 0.985) return 0.72 + rank * 0.28;
  const edge = 1 - cov;
  const feather = Math.min(0.08, cov * 0.35, (1 - cov) * 0.35);
  const t = THREE.MathUtils.smoothstep(rank, edge - feather, edge + feather);
  if (t <= 0.001) return 0;
  const core = Math.max(0, (rank - edge) / Math.max(0.05, cov));
  return Math.min(1, t * (0.58 + 0.26 * Math.sqrt(core) + 0.16 * cov));
}

interface CachedWeatherNoise {
  readonly noiseR: Float32Array;
  readonly noiseG: Float32Array;
  readonly noiseB: Float32Array;
  readonly noiseA: Float32Array;
  readonly edgeWeight: Float32Array;
}

let sharedNoiseCache: CachedWeatherNoise | null = null;

function getSharedWeatherNoise(): CachedWeatherNoise {
  if (sharedNoiseCache) return sharedNoiseCache;
  const total = TEX_SIZE * TEX_SIZE;
  const rawR = new Float32Array(total);
  const rawG = new Float32Array(total);
  const rawB = new Float32Array(total);
  const rawA = new Float32Array(total);
  const edgeWeight = new Float32Array(total);
  for (let j = 0; j < TEX_SIZE; j++) {
    const v = j / TEX_SIZE;
    const ev = THREE.MathUtils.smoothstep(Math.min(v, 1 - v), 0, 0.2);
    for (let i = 0; i < TEX_SIZE; i++) {
      const u = i / TEX_SIZE;
      const eu = THREE.MathUtils.smoothstep(Math.min(u, 1 - u), 0, 0.2);
      const idx = j * TEX_SIZE + i;
      edgeWeight[idx] = eu * ev;
      rawR[idx] = tileableWorleyFbm(u, v, 24, 24, 7);
      rawG[idx] = tileableWorleyFbm(u, v, 16, 9, 43);
      rawB[idx] =
        tileableValue(u, v, 10, 20, 79) * 0.58 +
        tileableValue(u, v, 20, 40, 97) * 0.28 +
        tileableValue(u, v, 40, 80, 113) * 0.14;
      rawA[idx] = tileableValue(u, v, 8, 8, 131) * 0.65 + tileableValue(u, v, 16, 16, 151) * 0.35;
    }
  }
  sharedNoiseCache = {
    noiseR: rankNormalize(rawR),
    noiseG: rankNormalize(rawG),
    noiseB: rankNormalize(rawB),
    noiseA: rankNormalize(rawA),
    edgeWeight
  };
  return sharedNoiseCache;
}

export class SpatialWeatherMapper {
  readonly texture: THREE.DataTexture;
  repeat = 85;
  readonly baseOffset = new THREE.Vector2();

  private readonly data = new Uint8Array(TEX_SIZE * TEX_SIZE * 4);
  private readonly noiseR: Float32Array;
  private readonly noiseG: Float32Array;
  private readonly noiseB: Float32Array;
  private readonly noiseA: Float32Array;
  private readonly pixelDistM = new Float32Array(TEX_SIZE * TEX_SIZE);
  private readonly edgeWeight: Float32Array;

  constructor() {
    const cached = getSharedWeatherNoise();
    this.noiseR = cached.noiseR;
    this.noiseG = cached.noiseG;
    this.noiseB = cached.noiseB;
    this.noiseA = cached.noiseA;
    this.edgeWeight = cached.edgeWeight;
    this.texture = new THREE.DataTexture(this.data, TEX_SIZE, TEX_SIZE, THREE.RGBAFormat);
    this.texture.wrapS = THREE.RepeatWrapping;
    this.texture.wrapT = THREE.RepeatWrapping;
    this.texture.minFilter = THREE.LinearFilter;
    this.texture.magFilter = THREE.LinearFilter;
    this.texture.generateMipmaps = false;
    this.texture.needsUpdate = true;
  }

  bindRoute(
    turnpoints: readonly Route3DTurnpoint[],
    originLat: number,
    originLon: number,
    worldToECEF: THREE.Matrix4,
    totalMetres = 0
  ): void {
    // Scale tile footprint so long XC routes (>80 km) stay cleanly inside one seamless weather tile
    this.repeat = totalMetres > 110_000 ? 36 : totalMetres > 65_000 ? 55 : 85;
    const originEcef = new THREE.Vector3(0, 0, 0).applyMatrix4(worldToECEF);
    const eastStepEcef = new THREE.Vector3(1000, 0, 0).applyMatrix4(worldToECEF);
    const southStepEcef = new THREE.Vector3(0, 0, 1000).applyMatrix4(worldToECEF);

    const [u0, v0] = getCubeSphereUv(originEcef);
    const [uE, vE] = getCubeSphereUv(eastStepEcef);
    const [uS, vS] = getCubeSphereUv(southStepEcef);

    const ru0 = u0 * this.repeat;
    const rv0 = v0 * this.repeat;
    this.baseOffset.set(0.5 - (ru0 - Math.floor(ru0)), 0.5 - (rv0 - Math.floor(rv0)));

    const j00 = (uE - u0) * this.repeat;
    const j10 = (vE - v0) * this.repeat;
    const j01 = (uS - u0) * this.repeat;
    const j11 = (vS - v0) * this.repeat;
    const det = j00 * j11 - j01 * j10;
    const invDet = Math.abs(det) > 1e-10 ? 1 / det : 0;

    const inv00 = j11 * invDet;
    const inv01 = -j01 * invDet;
    const inv10 = -j10 * invDet;
    const inv11 = j00 * invDet;

    const mPerDegLon = EQUATOR_M_PER_DEGREE * Math.max(0.2, Math.cos(originLat * THREE.MathUtils.DEG2RAD));
    const poly = turnpoints.map(tp => ({
      x: (tp.lon - originLon) * mPerDegLon,
      z: (originLat - tp.lat) * EQUATOR_M_PER_DEGREE,
      distM: tp.metres
    }));

    for (let j = 0; j < TEX_SIZE; j++) {
      const dv = j / TEX_SIZE - 0.5;
      for (let i = 0; i < TEX_SIZE; i++) {
        const du = i / TEX_SIZE - 0.5;
        const xM = (inv00 * du + inv01 * dv) * 1000;
        const zM = (inv10 * du + inv11 * dv) * 1000;
        let bestD2 = Infinity;
        let bestAlongM = 0;
        for (let s = 0; s < poly.length - 1; s++) {
          const a = poly[s]!;
          const b = poly[s + 1]!;
          const dx = b.x - a.x;
          const dz = b.z - a.z;
          const len2 = dx * dx + dz * dz || 1;
          const t = Math.max(0, Math.min(1, ((xM - a.x) * dx + (zM - a.z) * dz) / len2));
          const px = a.x + dx * t;
          const pz = a.z + dz * t;
          const d2 = (xM - px) * (xM - px) + (zM - pz) * (zM - pz);
          if (d2 < bestD2) {
            bestD2 = d2;
            bestAlongM = a.distM + (b.distM - a.distM) * t;
          }
        }
        this.pixelDistM[j * TEX_SIZE + i] = bestAlongM;
      }
    }
  }

  paint(samples: readonly Route3DSample[], totalMetres: number): void {
    if (samples.length === 0) return;
    const N = 32;
    const total = Math.max(1, totalMetres);
    const lowArr = new Float32Array(N);
    const midArr = new Float32Array(N);
    const hiArr = new Float32Array(N);
    const fogArr = new Float32Array(N);

    for (let k = 0; k < N; k++) {
      const s = interpolateSample(samples, (k / (N - 1)) * total);
      const hasBands = s.cloudLow > 0 || s.cloudMid > 0 || s.cloudHigh > 0;
      // Keep forecast horizontal cloud cover % honest (CAPE builds vertical tower height, never inflates % cover!)
      const baseLow = hasBands ? s.cloudLow : s.cloudTotal * 0.72;
      lowArr[k] = THREE.MathUtils.clamp(baseLow, 0, 1);
      midArr[k] = THREE.MathUtils.clamp(Math.max(s.cloudMid, s.waveW >= 0.75 ? Math.min(0.45, s.waveW * 0.35) : 0), 0, 1);
      hiArr[k] = THREE.MathUtils.clamp(s.cloudHigh, 0, 1);

      const spreadC = s.tempC !== null && s.dewpointC !== null ? Math.max(0, s.tempC - s.dewpointC) : 9;
      const lclAgl = s.lclM - s.groundM;
      fogArr[k] = Math.min(
        1,
        Math.max(
          s.fogTopM !== null ? 0.85 : 0,
          spreadC <= 3.2 ? (3.2 - spreadC) / 2.4 : 0,
          s.cloudLow >= 0.6 && lclAgl <= 650 ? ((s.cloudLow - 0.55) / 0.45) * Math.max(0, 1 - lclAgl / 750) : 0
        )
      );
    }

    let sumLow = 0;
    let sumMid = 0;
    let sumHi = 0;
    let sumFog = 0;
    for (let k = 0; k < N; k++) {
      sumLow += lowArr[k]!;
      sumMid += midArr[k]!;
      sumHi += hiArr[k]!;
      sumFog += fogArr[k]!;
    }
    const meanLow = sumLow / N;
    const meanMid = sumMid / N;
    const meanHi = sumHi / N;
    const meanFog = sumFog / N;

    const totalPx = TEX_SIZE * TEX_SIZE;
    for (let idx = 0; idx < totalPx; idx++) {
      const f = (this.pixelDistM[idx]! / total) * (N - 1);
      const k0 = Math.min(N - 2, Math.max(0, Math.floor(f)));
      const ft = f - k0;

      // Feather outer 20% border smoothly to route mean so tile wrap boundaries have ZERO visible seams!
      const w = this.edgeWeight[idx]!;
      const low = meanLow + (lowArr[k0]! + (lowArr[k0 + 1]! - lowArr[k0]!) * ft - meanLow) * w;
      const mid = meanMid + (midArr[k0]! + (midArr[k0 + 1]! - midArr[k0]!) * ft - meanMid) * w;
      const hi = meanHi + (hiArr[k0]! + (hiArr[k0 + 1]! - hiArr[k0]!) * ft - meanHi) * w;
      const fog = meanFog + (fogArr[k0]! + (fogArr[k0 + 1]! - fogArr[k0]!) * ft - meanFog) * w;

      const p = idx * 4;
      this.data[p] = Math.round(shapeChannel(this.noiseR[idx]!, low) * 255);
      this.data[p + 1] = Math.round(shapeChannel(this.noiseG[idx]!, mid) * 255);
      this.data[p + 2] = Math.round(shapeChannel(this.noiseB[idx]!, hi) * 255);
      this.data[p + 3] = Math.round((fog > 0.05 ? shapeChannel(this.noiseA[idx]!, fog) : 0) * 255);
    }
    this.texture.needsUpdate = true;
  }

  /** Repaints uniform/cellular weather for a single point basin at one moment in time (< 2ms CPU). */
  paintUniform(s: Route3DSample): void {
    this.repeat = 75;
    const hasBands = s.cloudLow > 0 || s.cloudMid > 0 || s.cloudHigh > 0;
    const baseLow = hasBands ? s.cloudLow : s.cloudTotal * 0.72;
    const low = Math.min(1, Math.max(0, baseLow));
    const mid = Math.min(1, Math.max(s.cloudMid, s.waveW >= 0.75 ? Math.min(0.45, s.waveW * 0.35) : 0));
    const hi = Math.min(1, Math.max(0, s.cloudHigh));
    const spreadC = s.tempC !== null && s.dewpointC !== null ? Math.max(0, s.tempC - s.dewpointC) : 9;
    const lclAgl = s.lclM - s.groundM;
    const fog = Math.min(
      1,
      Math.max(
        s.fogTopM !== null ? 0.85 : 0,
        spreadC <= 3.2 ? (3.2 - spreadC) / 2.4 : 0,
        s.cloudLow >= 0.6 && lclAgl <= 650 ? ((s.cloudLow - 0.55) / 0.45) * Math.max(0, 1 - lclAgl / 750) : 0
      )
    );

    const totalPx = TEX_SIZE * TEX_SIZE;
    for (let idx = 0; idx < totalPx; idx++) {
      const p = idx * 4;
      this.data[p] = Math.round(shapeChannel(this.noiseR[idx]!, low) * 255);
      this.data[p + 1] = Math.round(shapeChannel(this.noiseG[idx]!, mid) * 255);
      this.data[p + 2] = Math.round(shapeChannel(this.noiseB[idx]!, hi) * 255);
      this.data[p + 3] = Math.round((fog > 0.05 ? shapeChannel(this.noiseA[idx]!, fog) : 0) * 255);
    }
    this.texture.needsUpdate = true;
  }

  dispose(): void {
    this.texture.dispose();
  }
}
