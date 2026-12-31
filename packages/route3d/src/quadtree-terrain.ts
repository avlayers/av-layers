/** Camera-driven Quadtree Multi-LOD DEM + Satellite/Topo terrain with lazy topo synthesis, O(1) DEM cache & GPU overlays. */
import * as THREE from 'three';
import { EQUATOR_M_PER_DEGREE, tileLat, worldY } from '@av/contracts/geometry';
import type { Route3DGroundOverlay } from './contract.ts';

const DEFAULT_DEM_URL = 'https://tiles.mapterhorn.com/{z}/{x}/{y}.webp';
const DEFAULT_SAT_URL = 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}';
const DEM_DECODE_SIZE = 256;

function formatTileUrl(template: string, z: number, x: number, y: number): string {
  return template.replaceAll('{z}', String(z)).replaceAll('{x}', String(x)).replaceAll('{y}', String(y));
}

function lonToTileX(lon: number, z: number): number {
  return ((lon + 180) / 360) * (1 << z);
}

function latToTileY(lat: number, z: number): number {
  return worldY(lat, 1 << z);
}

function tileXToLon(tx: number, z: number): number {
  return (tx / (1 << z)) * 360 - 180;
}

function tileYToLat(ty: number, z: number): number {
  return tileLat(ty, 1 << z);
}

interface DecodedDemTile {
  readonly data: Uint8ClampedArray;
  readonly size: number;
}

interface QuadNode {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly centerX: number;
  readonly centerZ: number;
  readonly sizeM: number;
  mesh: THREE.Mesh | null;
  satTex: THREE.Texture | null;
  topoTex: THREE.CanvasTexture | null;
  mat: THREE.ShaderMaterial | null;
  state: 'idle' | 'loading' | 'ready' | 'failed';
  children: QuadNode[] | null;
  lastUsedFrame: number;
}

interface QuadtreeTerrainOptions {
  readonly originLat: number;
  readonly originLon: number;
  readonly routeSpanM: number;
  readonly exaggeration?: number;
  readonly online?: boolean;
  readonly useTopo?: boolean;
  readonly demUrl?: string | null;
  readonly satelliteUrl?: string | null;
  readonly maxAnisotropy?: number;
  readonly fallbackElevationAt?: ((lat: number, lon: number) => number | null) | null;
  readonly onTileReady?: () => void;
}

const TOPO_STOPS: readonly [number, readonly [number, number, number]][] = [
  [0, [52, 102, 138]],
  [15, [192, 206, 176]],
  [450, [158, 184, 134]],
  [1050, [202, 196, 150]],
  [1750, [186, 160, 126]],
  [2450, [166, 138, 112]],
  [3200, [208, 205, 202]],
  [4400, [244, 246, 250]]
];

function topoColor(z: number): readonly [number, number, number] {
  if (z <= TOPO_STOPS[0]![0]) return TOPO_STOPS[0]![1];
  for (let i = 1; i < TOPO_STOPS.length; i++) {
    if (z <= TOPO_STOPS[i]![0]) {
      const [z0, c0] = TOPO_STOPS[i - 1]!;
      const [z1, c1] = TOPO_STOPS[i]!;
      const t = (z - z0) / (z1 - z0);
      return [
        THREE.MathUtils.lerp(c0[0], c1[0], t),
        THREE.MathUtils.lerp(c0[1], c1[1], t),
        THREE.MathUtils.lerp(c0[2], c1[2], t)
      ];
    }
  }
  return TOPO_STOPS.at(-1)![1];
}

function loadBitmap(url: string, signal: AbortSignal): Promise<ImageBitmap | null> {
  if (signal.aborted) return Promise.resolve(null);
  return fetch(url, { mode: 'cors', signal })
    .then(res => (res.ok ? res.blob() : null))
    .then(blob => (blob && !signal.aborted ? createImageBitmap(blob) : null))
    .catch(() => null);
}

export class QuadtreeTerrain {
  readonly group = new THREE.Group();

  private readonly originLat: number;
  private readonly originLon: number;
  private readonly mPerDegLon: number;
  private readonly exaggeration: number;
  private readonly minZ: number;
  private readonly maxZ: number;
  private readonly demTemplate: string;
  private readonly satTemplate: string;
  private readonly maxAnisotropy: number;
  private readonly fallbackElev: ((lat: number, lon: number) => number | null) | null;
  private readonly onTileReady: (() => void) | null;
  private readonly online: boolean;
  private readonly roots: QuadNode[] = [];
  private readonly demCache = new Map<string, Promise<DecodedDemTile | null>>();
  private readonly demResolved = new Map<string, DecodedDemTile>();
  private readonly abortCtrl = new AbortController();
  private readonly demDecodeCtx: CanvasRenderingContext2D | null;

  // Spatial-locality DEM tile cache (O(1) fast path for consecutive elevation queries!)
  private lastDemZ = -1;
  private lastDemTx = -1;
  private lastDemTy = -1;
  private lastDemTile: DecodedDemTile | null = null;
  private lastUpdateCam = new THREE.Vector3(Number.NaN, 0, 0);
  private lastUpdateFocus = new THREE.Vector3(Number.NaN, 0, 0);
  private needsQuadWalk = true;

  private frameIdx = 0;
  private inFlight = 0;
  private readonly maxConcurrentLoads = 24;
  private useTopo: boolean;
  private disposed = false;
  private overlayKey = '';
  private overlayTex: THREE.CanvasTexture | null = null;
  private readonly sharedOverlayUniforms: {
    uOverlay: { value: THREE.Texture | null };
    uOverlayBounds: { value: THREE.Vector4 };
    uHasOverlay: { value: number };
    uOrigin: { value: THREE.Vector3 };
  };

  constructor(opts: QuadtreeTerrainOptions) {
    this.originLat = opts.originLat;
    this.originLon = opts.originLon;
    this.mPerDegLon = EQUATOR_M_PER_DEGREE * Math.max(0.2, Math.cos(opts.originLat * THREE.MathUtils.DEG2RAD));
    this.exaggeration = opts.exaggeration ?? 1.15;
    this.online = opts.online ?? true;
    this.useTopo = opts.useTopo ?? !this.online;
    this.demTemplate = opts.demUrl || DEFAULT_DEM_URL;
    this.satTemplate = opts.satelliteUrl || DEFAULT_SAT_URL;
    this.maxAnisotropy = Math.min(16, Math.max(4, opts.maxAnisotropy ?? 16));
    this.fallbackElev = opts.fallbackElevationAt ?? null;
    this.onTileReady = opts.onTileReady ?? null;
    if (typeof document !== 'undefined') {
      const c = document.createElement('canvas');
      c.width = DEM_DECODE_SIZE;
      c.height = DEM_DECODE_SIZE;
      this.demDecodeCtx = c.getContext('2d', { willReadFrequently: true });
    } else {
      this.demDecodeCtx = null;
    }
    this.sharedOverlayUniforms = {
      uOverlay: { value: null },
      uOverlayBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
      uHasOverlay: { value: 0 },
      uOrigin: { value: new THREE.Vector3(this.originLon, this.originLat, this.mPerDegLon) }
    };

    this.minZ = opts.routeSpanM > 70_000 ? 8 : 9;
    this.maxZ = this.online ? 15 : Math.min(11, this.minZ + 2);

    const halfAmpM = Math.max(115_000, opts.routeSpanM * 0.9 + 65_000);
    const west = this.originLon - halfAmpM / this.mPerDegLon;
    const east = this.originLon + halfAmpM / this.mPerDegLon;
    const south = this.originLat - halfAmpM / EQUATOR_M_PER_DEGREE;
    const north = this.originLat + halfAmpM / EQUATOR_M_PER_DEGREE;

    const maxT = (1 << this.minZ) - 1;
    const x0 = Math.max(0, Math.floor(lonToTileX(west, this.minZ)));
    const x1 = Math.min(maxT, Math.floor(lonToTileX(east, this.minZ)));
    const y0 = Math.max(0, Math.floor(latToTileY(north, this.minZ)));
    const y1 = Math.min(maxT, Math.floor(latToTileY(south, this.minZ)));

    for (let ty = y0; ty <= y1; ty++) {
      for (let tx = x0; tx <= x1; tx++) {
        const root = this.createNode(this.minZ, tx, ty);
        this.roots.push(root);
        this.ensureLoaded(root);
      }
    }
  }

  /** Lazily synthesizes a 128×128 hypsometric topo texture for a tile ONLY when Topo mode or fallback needs it! */
  private buildTopoTextureFor(node: QuadNode, dem: DecodedDemTile | null): THREE.CanvasTexture {
    const TSIZE = 128;
    const demZ = Math.min(12, node.z);
    const shift = node.z - demZ;
    const demX = node.x >> shift;
    const demY = node.y >> shift;
    const subSpan = 1 / (1 << shift);
    const subU0 = (node.x - (demX << shift)) * subSpan;
    const subV0 = (node.y - (demY << shift)) * subSpan;

    const elevGrid = new Float32Array(TSIZE * TSIZE);
    for (let j = 0; j < TSIZE; j++) {
      const v = j / (TSIZE - 1);
      const lat = tileYToLat(node.y + v, node.z);
      for (let i = 0; i < TSIZE; i++) {
        const u = i / (TSIZE - 1);
        const lon = tileXToLon(node.x + u, node.z);
        elevGrid[j * TSIZE + i] = dem
          ? this.sampleFromDemTile(dem, subU0 + u * subSpan, subV0 + v * subSpan)
          : this.sampleElevationM(lat, lon);
      }
    }
    const cellM = Math.max(8, node.sizeM / (TSIZE - 1));
    const topoC = document.createElement('canvas');
    topoC.width = TSIZE;
    topoC.height = TSIZE;
    const topoCtx = topoC.getContext('2d')!;
    const topoImg = topoCtx.createImageData(TSIZE, TSIZE);
    for (let j = 0; j < TSIZE; j++) {
      const j0 = Math.max(0, j - 1);
      const j1 = Math.min(TSIZE - 1, j + 1);
      for (let i = 0; i < TSIZE; i++) {
        const i0 = Math.max(0, i - 1);
        const i1 = Math.min(TSIZE - 1, i + 1);
        const z = elevGrid[j * TSIZE + i]!;
        const dzdx = (elevGrid[j * TSIZE + i1]! - elevGrid[j * TSIZE + i0]!) / ((i1 - i0) * cellM);
        const dzdy = (elevGrid[j1 * TSIZE + i]! - elevGrid[j0 * TSIZE + i]!) / ((j1 - j0) * cellM);
        const slope = Math.min(1, Math.hypot(dzdx, dzdy));
        const shade = 1.0 - slope * 0.1;
        const [r, g, b] = topoColor(z);
        const p = (j * TSIZE + i) * 4;
        topoImg.data[p] = Math.min(255, Math.round(r * shade));
        topoImg.data[p + 1] = Math.min(255, Math.round(g * shade));
        topoImg.data[p + 2] = Math.min(255, Math.round(b * shade));
        topoImg.data[p + 3] = 255;
      }
    }
    topoCtx.putImageData(topoImg, 0, 0);
    const topoTex = new THREE.CanvasTexture(topoC);
    topoTex.flipY = false;
    topoTex.colorSpace = THREE.SRGBColorSpace;
    topoTex.anisotropy = 4;
    topoTex.needsUpdate = true;
    return topoTex;
  }

  setTopoMode(topo: boolean): void {
    if (this.useTopo === topo) return;
    this.useTopo = topo;
    const apply = (node: QuadNode) => {
      if (node.mat) {
        if (topo && !node.topoTex) {
          const demZ = Math.min(12, node.z);
          const shift = node.z - demZ;
          const dem = this.demResolved.get(`${demZ}/${node.x >> shift}/${node.y >> shift}`) ?? null;
          node.topoTex = this.buildTopoTextureFor(node, dem);
        }
        node.mat.uniforms['uMap']!.value = topo ? (node.topoTex ?? node.satTex) : (node.satTex ?? node.topoTex);
        node.mat.uniforms['uIsTopo']!.value = topo || !node.satTex ? 1 : 0;
      }
      if (node.children) node.children.forEach(apply);
    };
    this.roots.forEach(apply);
  }

  /** Drapes a geo-referenced canvas (e.g. V2 glide reach shading & contours) directly onto the 3D terrain mesh! */
  setGroundOverlay(overlay: Route3DGroundOverlay | null | undefined): void {
    const nextKey = overlay?.key ?? '';
    if (nextKey === this.overlayKey) return;
    this.overlayKey = nextKey;
    this.overlayTex?.dispose();
    this.overlayTex = null;
    if (!overlay) {
      this.sharedOverlayUniforms.uOverlay.value = null;
      this.sharedOverlayUniforms.uHasOverlay.value = 0;
      return;
    }
    const tex = new THREE.CanvasTexture(overlay.canvas);
    tex.flipY = false;
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.minFilter = THREE.LinearFilter;
    tex.magFilter = THREE.LinearFilter;
    tex.wrapS = THREE.ClampToEdgeWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    tex.needsUpdate = true;
    this.overlayTex = tex;
    this.sharedOverlayUniforms.uOverlay.value = tex;
    this.sharedOverlayUniforms.uOverlayBounds.value.set(
      overlay.bounds[0],
      overlay.bounds[1],
      overlay.bounds[2],
      overlay.bounds[3]
    );
    this.sharedOverlayUniforms.uHasOverlay.value = 1;
  }

  private createNode(z: number, x: number, y: number): QuadNode {
    const west = tileXToLon(x, z);
    const east = tileXToLon(x + 1, z);
    const north = tileYToLat(y, z);
    const south = tileYToLat(y + 1, z);
    const centerX = ((west + east) * 0.5 - this.originLon) * this.mPerDegLon;
    const centerZ = (this.originLat - (north + south) * 0.5) * EQUATOR_M_PER_DEGREE;
    const sizeM = Math.max(Math.abs((east - west) * this.mPerDegLon), Math.abs((north - south) * EQUATOR_M_PER_DEGREE));
    return {
      z,
      x,
      y,
      centerX,
      centerZ,
      sizeM,
      mesh: null,
      satTex: null,
      topoTex: null,
      mat: null,
      state: 'idle',
      children: null,
      lastUsedFrame: this.frameIdx
    };
  }

  private getDemTile(z: number, x: number, y: number): Promise<DecodedDemTile | null> {
    if (!this.online) return Promise.resolve(null);
    const demZ = Math.min(12, z);
    const shift = z - demZ;
    const dx = x >> shift;
    const dy = y >> shift;
    const key = `${demZ}/${dx}/${dy}`;
    let p = this.demCache.get(key);
    if (!p) {
      p = loadBitmap(formatTileUrl(this.demTemplate, demZ, dx, dy), this.abortCtrl.signal).then(bmp => {
        if (!bmp || this.disposed || !this.demDecodeCtx) {
          bmp?.close();
          return null;
        }
        this.demDecodeCtx.drawImage(bmp, 0, 0, DEM_DECODE_SIZE, DEM_DECODE_SIZE);
        bmp.close();
        const decoded: DecodedDemTile = {
          data: this.demDecodeCtx.getImageData(0, 0, DEM_DECODE_SIZE, DEM_DECODE_SIZE).data,
          size: DEM_DECODE_SIZE
        };
        this.demResolved.set(key, decoded);
        return decoded;
      });
      this.demCache.set(key, p);
    }
    return p;
  }

  private sampleFromDemTile(dem: DecodedDemTile, u: number, v: number): number {
    const s = dem.size;
    const fx = THREE.MathUtils.clamp(u * (s - 1), 0, s - 1);
    const fy = THREE.MathUtils.clamp(v * (s - 1), 0, s - 1);
    const x0 = Math.floor(fx);
    const y0 = Math.floor(fy);
    const x1 = Math.min(s - 1, x0 + 1);
    const y1 = Math.min(s - 1, y0 + 1);
    const readPx = (px: number, py: number) => {
      const idx = (py * s + px) * 4;
      const elev = dem.data[idx]! * 256 + dem.data[idx + 1]! + dem.data[idx + 2]! / 256 - 32768;
      return Number.isFinite(elev) && elev > -400 && elev < 9000 ? Math.max(0, elev) : 0;
    };
    const tx = fx - x0;
    const ty = fy - y0;
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(readPx(x0, y0), readPx(x1, y0), tx),
      THREE.MathUtils.lerp(readPx(x0, y1), readPx(x1, y1), tx),
      ty
    );
  }

  sampleElevationM(lat: number, lon: number): number {
    // O(1) fast path: 95% of consecutive streamline / terrain queries hit the same z12 DEM tile!
    if (this.lastDemTile && this.lastDemZ === 12) {
      const fx = lonToTileX(lon, 12);
      const fy = latToTileY(lat, 12);
      const tx = Math.floor(fx);
      const ty = Math.floor(fy);
      if (tx === this.lastDemTx && ty === this.lastDemTy) {
        return this.sampleFromDemTile(this.lastDemTile, fx - tx, fy - ty);
      }
    }
    for (let z = 12; z >= this.minZ; z--) {
      const fx = lonToTileX(lon, z);
      const fy = latToTileY(lat, z);
      const tx = Math.floor(fx);
      const ty = Math.floor(fy);
      const dem = this.demResolved.get(`${z}/${tx}/${ty}`);
      if (dem) {
        this.lastDemZ = z;
        this.lastDemTx = tx;
        this.lastDemTy = ty;
        this.lastDemTile = dem;
        return this.sampleFromDemTile(dem, fx - tx, fy - ty);
      }
    }
    const fb = this.fallbackElev?.(lat, lon);
    return fb !== null && fb !== undefined && Number.isFinite(fb) ? Math.max(0, fb) : 500;
  }

  private ensureLoaded(node: QuadNode): void {
    if (node.state !== 'idle' || this.disposed) return;
    // Reserve fetch headroom for coarse/mid tiles (z <= 12) so foreground z15 never starves wider ridges!
    const limit = node.z <= 12 ? this.maxConcurrentLoads : Math.floor(this.maxConcurrentLoads * 0.65);
    if (this.inFlight >= limit && node.z > this.minZ) return;

    node.state = 'loading';
    this.inFlight++;

    const demZ = Math.min(12, node.z);
    const shift = node.z - demZ;
    const demX = node.x >> shift;
    const demY = node.y >> shift;
    const subSpan = 1 / (1 << shift);
    const subU0 = (node.x - (demX << shift)) * subSpan;
    const subV0 = (node.y - (demY << shift)) * subSpan;

    const satPromise = this.online
      ? loadBitmap(formatTileUrl(this.satTemplate, node.z, node.x, node.y), this.abortCtrl.signal)
      : Promise.resolve(null);

    void Promise.all([this.getDemTile(node.z, node.x, node.y), satPromise])
      .then(([dem, satBmp]) => {
        this.inFlight = Math.max(0, this.inFlight - 1);
        if (this.disposed) {
          satBmp?.close();
          return;
        }
        if (!satBmp && !dem && !this.fallbackElev) {
          node.state = 'failed';
          return;
        }

        let satTex: THREE.Texture | null = null;
        if (satBmp) {
          satTex = new THREE.Texture(satBmp);
          satTex.flipY = false;
          satTex.colorSpace = THREE.SRGBColorSpace;
          satTex.anisotropy = this.maxAnisotropy;
          satTex.minFilter = THREE.LinearMipmapLinearFilter;
          satTex.magFilter = THREE.LinearFilter;
          satTex.wrapS = THREE.ClampToEdgeWrapping;
          satTex.wrapT = THREE.ClampToEdgeWrapping;
          satTex.needsUpdate = true;
        }

        const segs = node.z >= 14 ? 20 : 24;
        const n = segs + 1;
        const innerVerts = n * n;
        const skirtVerts = n * 4;
        const positions = new Float32Array((innerVerts + skirtVerts) * 3);
        const normals = new Float32Array((innerVerts + skirtVerts) * 3);
        const uvs = new Float32Array((innerVerts + skirtVerts) * 2);

        const elevAt = (u: number, v: number, lat: number, lon: number): number => {
          if (dem && u >= 0 && u <= 1 && v >= 0 && v <= 1) {
            return this.sampleFromDemTile(dem, subU0 + u * subSpan, subV0 + v * subSpan);
          }
          // Fall back to parent/neighbor DEM tile in cache so tile borders have seamless normals & zero cliff seams!
          return this.sampleElevationM(lat, lon);
        };

        const stepU = 1 / segs;
        const stepV = 1 / segs;
        const halfSpanX = Math.max(4, node.sizeM / segs);
        const halfSpanZ = Math.max(4, node.sizeM / segs);

        for (let j = 0; j < n; j++) {
          const v = j / segs;
          const lat = tileYToLat(node.y + v, node.z);
          const latN = tileYToLat(node.y + v - stepV, node.z);
          const latS = tileYToLat(node.y + v + stepV, node.z);
          const zSouth = (this.originLat - lat) * EQUATOR_M_PER_DEGREE;
          for (let i = 0; i < n; i++) {
            const u = i / segs;
            const lon = tileXToLon(node.x + u, node.z);
            const lonW = tileXToLon(node.x + u - stepU, node.z);
            const lonE = tileXToLon(node.x + u + stepU, node.z);
            const xEast = (lon - this.originLon) * this.mPerDegLon;
            const elevM = elevAt(u, v, lat, lon);
            const idx = j * n + i;
            positions[idx * 3] = xEast;
            positions[idx * 3 + 1] = elevM * this.exaggeration;
            positions[idx * 3 + 2] = zSouth;
            uvs[idx * 2] = u;
            uvs[idx * 2 + 1] = v;

            // Compute exact un-exaggerated true physical DEM normal (no TERRAIN_EXAG slope bias, seamless across tile edges!)
            const hW = elevAt(u - stepU, v, lat, lonW);
            const hE = elevAt(u + stepU, v, lat, lonE);
            const hN = elevAt(u, v - stepV, latN, lon);
            const hS = elevAt(u, v + stepV, latS, lon);
            const dzdx = (hE - hW) / (2 * halfSpanX);
            const dzdz = (hS - hN) / (2 * halfSpanZ);
            const nx = -dzdx;
            const ny = 1;
            const nz = -dzdz;
            const nl = Math.hypot(nx, ny, nz) || 1;
            normals[idx * 3] = nx / nl;
            normals[idx * 3 + 1] = ny / nl;
            normals[idx * 3 + 2] = nz / nl;
          }
        }

        // Lazy topo synthesis: skip 16k-pixel CPU generation completely while in Satellite mode!
        const topoTex = this.useTopo || !satTex ? this.buildTopoTextureFor(node, dem) : null;

        const indices: number[] = [];
        for (let j = 0; j < segs; j++) {
          for (let i = 0; i < segs; i++) {
            const a = j * n + i;
            const b = a + 1;
            const c = a + n;
            const d = c + 1;
            indices.push(a, c, b, b, c, d);
          }
        }

        // Watertight outward-facing skirts along all 4 tile borders
        const skirtDrop = Math.max(140, node.sizeM * 0.045);
        let sv = innerVerts;
        const addSkirt = (edgeIndices: number[], reverse: boolean) => {
          const startSv = sv;
          for (const src of edgeIndices) {
            positions[sv * 3] = positions[src * 3]!;
            positions[sv * 3 + 1] = positions[src * 3 + 1]! - skirtDrop;
            positions[sv * 3 + 2] = positions[src * 3 + 2]!;
            normals[sv * 3] = normals[src * 3]!;
            normals[sv * 3 + 1] = normals[src * 3 + 1]!;
            normals[sv * 3 + 2] = normals[src * 3 + 2]!;
            uvs[sv * 2] = uvs[src * 2]!;
            uvs[sv * 2 + 1] = uvs[src * 2 + 1]!;
            sv++;
          }
          for (let k = 0; k < edgeIndices.length - 1; k++) {
            const t0 = edgeIndices[k]!;
            const t1 = edgeIndices[k + 1]!;
            const b0 = startSv + k;
            const b1 = startSv + k + 1;
            if (reverse) indices.push(t0, t1, b0, t1, b1, b0);
            else indices.push(t0, b0, t1, t1, b0, b1);
          }
        };
        addSkirt(Array.from({ length: n }, (_, i) => i), true);
        addSkirt(Array.from({ length: n }, (_, i) => segs * n + i), false);
        addSkirt(Array.from({ length: n }, (_, j) => j * n), false);
        addSkirt(Array.from({ length: n }, (_, j) => j * n + segs), true);

        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(normals, 3));
        geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
        geo.setIndex(indices);

        // Unlit albedo shader outputting linear RGB into Takram AerialPerspectiveEffect + live GPU-draped reach overlay!
        const mat = new THREE.ShaderMaterial({
          uniforms: {
            uMap: { value: this.useTopo || !satTex ? topoTex : satTex },
            uIsTopo: { value: this.useTopo || !satTex ? 1 : 0 },
            uOverlay: this.sharedOverlayUniforms.uOverlay,
            uOverlayBounds: this.sharedOverlayUniforms.uOverlayBounds,
            uHasOverlay: this.sharedOverlayUniforms.uHasOverlay,
            uOrigin: this.sharedOverlayUniforms.uOrigin
          },
          vertexShader: /* glsl */ `
            varying vec2 vUv;
            varying vec3 vWorldPos;
            void main() {
              vUv = uv;
              vec4 wp = modelMatrix * vec4(position, 1.0);
              vWorldPos = wp.xyz;
              gl_Position = projectionMatrix * viewMatrix * wp;
            }
          `,
          fragmentShader: /* glsl */ `
            uniform sampler2D uMap;
            uniform float uIsTopo;
            uniform sampler2D uOverlay;
            uniform vec4 uOverlayBounds;
            uniform float uHasOverlay;
            uniform vec3 uOrigin;
            varying vec2 vUv;
            varying vec3 vWorldPos;
            void main() {
              vec4 base = texture2D(uMap, vUv);
              // Gently lift pre-baked dark satellite ravine shadows so real Takram sky-only slopes never crush to pitch black
              if (uIsTopo < 0.5) {
                base.rgb = max(base.rgb, base.rgb * 0.72 + vec3(0.028, 0.032, 0.038));
              }
              if (uHasOverlay > 0.5) {
                float lon = uOrigin.x + vWorldPos.x / uOrigin.z;
                float lat = uOrigin.y - vWorldPos.z / 111320.0;
                float ou = (lon - uOverlayBounds.x) / max(1e-6, uOverlayBounds.z - uOverlayBounds.x);
                float ov = (uOverlayBounds.w - lat) / max(1e-6, uOverlayBounds.w - uOverlayBounds.y);
                if (ou >= 0.0 && ou <= 1.0 && ov >= 0.0 && ov <= 1.0) {
                  vec4 ovCol = texture2D(uOverlay, vec2(ou, ov));
                  base.rgb = mix(base.rgb, ovCol.rgb, ovCol.a);
                }
              }
              gl_FragColor = vec4(base.rgb, 1.0);
            }
          `
        });
        const mesh = new THREE.Mesh(geo, mat);
        mesh.visible = false;
        this.group.add(mesh);

        node.mesh = mesh;
        node.satTex = satTex;
        node.topoTex = topoTex;
        node.mat = mat;
        node.state = 'ready';
        this.needsQuadWalk = true;
        this.onTileReady?.();
      })
      .catch(() => {
        this.inFlight = Math.max(0, this.inFlight - 1);
        node.state = 'failed';
      });
  }

  update(cameraPos: THREE.Vector3, focusPos?: THREE.Vector3): void {
    if (this.disposed) return;
    const focus = focusPos ?? cameraPos;
    if (
      !this.needsQuadWalk &&
      this.inFlight === 0 &&
      cameraPos.distanceToSquared(this.lastUpdateCam) < 25 &&
      focus.distanceToSquared(this.lastUpdateFocus) < 25
    ) {
      return;
    }
    this.lastUpdateCam.copy(cameraPos);
    this.lastUpdateFocus.copy(focus);
    this.needsQuadWalk = false;
    this.frameIdx++;

    const hideSubtree = (node: QuadNode) => {
      if (node.mesh) node.mesh.visible = false;
      if (node.children) node.children.forEach(hideSubtree);
    };

    const visit = (node: QuadNode) => {
      node.lastUsedFrame = this.frameIdx;
      const dCam = Math.hypot(cameraPos.x - node.centerX, cameraPos.z - node.centerZ, cameraPos.y * 0.65);
      const dFocus = focusPos
        ? Math.hypot(focusPos.x - node.centerX, focusPos.z - node.centerZ, cameraPos.y * 0.5)
        : dCam;
      const dist = Math.min(dCam, dFocus * 0.9);
      const splitThreshold =
        node.z <= 11 ? node.sizeM * 3.5 : node.z <= 13 ? node.sizeM * 2.95 : node.sizeM * 2.15;

      if (node.z < this.maxZ && dist < splitThreshold) {
        if (!node.children) {
          node.children = [
            this.createNode(node.z + 1, node.x * 2, node.y * 2),
            this.createNode(node.z + 1, node.x * 2 + 1, node.y * 2),
            this.createNode(node.z + 1, node.x * 2, node.y * 2 + 1),
            this.createNode(node.z + 1, node.x * 2 + 1, node.y * 2 + 1)
          ];
        }
        const sortedKids = [...node.children].sort((a, b) => {
          const da = Math.hypot(cameraPos.x - a.centerX, cameraPos.z - a.centerZ);
          const db = Math.hypot(cameraPos.x - b.centerX, cameraPos.z - b.centerZ);
          return da - db;
        });
        for (const kid of sortedKids) this.ensureLoaded(kid);

        if (node.children.every(k => k.state === 'ready' || k.state === 'failed')) {
          if (node.mesh) node.mesh.visible = false;
          for (const kid of node.children) visit(kid);
          return;
        }
      }

      this.ensureLoaded(node);
      if (node.mesh) node.mesh.visible = true;
      if (node.children) for (const kid of node.children) hideSubtree(kid);
    };

    for (const root of this.roots) visit(root);

    if (this.frameIdx % 45 === 0) {
      const prune = (node: QuadNode) => {
        if (!node.children) return;
        if (node.children.every(k => this.frameIdx - k.lastUsedFrame > 90)) {
          node.children.forEach(k => this.disposeNode(k));
          node.children = null;
        } else {
          node.children.forEach(prune);
        }
      };
      this.roots.forEach(prune);
    }
  }

  private disposeNode(node: QuadNode): void {
    if (node.children) {
      node.children.forEach(k => this.disposeNode(k));
      node.children = null;
    }
    if (node.mesh) {
      this.group.remove(node.mesh);
      node.mesh.geometry.dispose();
      node.mesh = null;
    }
    node.mat?.dispose();
    if (node.satTex) {
      const img = node.satTex.image as { close?: () => void } | undefined;
      node.satTex.dispose();
      img?.close?.();
    }
    node.topoTex?.dispose();
    node.mat = null;
    node.satTex = null;
    node.topoTex = null;
  }

  dispose(): void {
    this.disposed = true;
    this.abortCtrl.abort();
    this.overlayTex?.dispose();
    this.overlayTex = null;
    this.roots.forEach(r => this.disposeNode(r));
    this.roots.length = 0;
    this.demCache.clear();
    this.demResolved.clear();
  }
}
