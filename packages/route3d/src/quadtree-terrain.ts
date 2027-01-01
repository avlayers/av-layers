/** Camera-driven Quadtree Multi-LOD DEM + Satellite/Topo terrain with lazy topo synthesis, O(1) DEM cache & GPU overlays. */
import * as THREE from 'three';
import { decodeTerrarium, TERRAIN_TILE_SIZE } from '@av/client/terrain';
import { EQUATOR_M_PER_DEGREE, tileLat, worldY } from '@av/contracts/geometry';
import type { Route3DGroundOverlay, Route3DImagery } from './contract.ts';

/** Deepest height tile read: 512 px at z11 is the 256 px z12 grid. Deeper nodes sample their ancestor. */
const DEM_Z_MAX = 11;
/** Decoded height tiles kept across views and reopenings, 512 KB each. */
const HEIGHTS_KEPT = 48;
/** Deepest node, for its imagery alone: about 0.8 m a pixel in the Alps. */
const IMAGERY_Z_MAX = 17;
/** Away from a place, nodes to here fill the view first, from one or two height tiles. */
const FILL_Z = 10;
/** Nodes to here cover the view; deeper ones sharpen it. */
const COVER_Z = 12;
/** The first cover shares imagery this many zooms coarser; each node then gets its own. */
const COVER_BLUR = 2;
/** The first cover holds back detail for at most this long, ms. */
export const COVER_WAIT_MS = 8_000;
/** A tile that has not arrived by now has failed, ms. */
const TILE_WAIT_MS = 45_000;
/** Marks the service worker's 404 for a tile this device does not hold, which the server may have. */
const MISS_HEADER = 'x-av-miss';
/** A failed tile is asked for again after this long, ms. */
const RETRY_MS = 15_000;
/** Each failure doubles the wait, up to this many times. */
const RETRY_DOUBLINGS = 4;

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
  /** Whole metres MSL, row-major, `size`² cells. */
  readonly data: Int16Array;
  readonly size: number;
}

/** Decoded heights by tile URL, least recently used first. Shared by every terrain so a reopened view reads memory. */
const heights = new Map<string, DecodedDemTile>();
/** Counts height tiles kept, so a remembered lookup knows when a finer tile may have come. */
let heightsKept = 0;
const heightsLoading = new Map<string, Promise<DecodedDemTile | null>>();
/** URLs of height and imagery tiles the server answered 404 for: never asked again. */
const absent = new Set<string>();
/** A tile's bytes, or null when it failed. */
async function fetchTile(url: string, signal?: AbortSignal): Promise<Blob | null> {
  if (absent.has(url)) return null;
  const late = AbortSignal.timeout(TILE_WAIT_MS);
  const res = await fetch(url, { mode: 'cors', signal: signal ? AbortSignal.any([signal, late]) : late });
  if (res.status === 404 && !res.headers.has(MISS_HEADER)) absent.add(url);
  return res.ok ? res.blob() : null;
}
function keepHeights(url: string, tile: DecodedDemTile): void {
  if (!heights.delete(url)) heightsKept++;
  heights.set(url, tile);
  if (heights.size > HEIGHTS_KEPT) heights.delete(heights.keys().next().value!);
}
/** The decoded tile at `url`, from memory or the network (the HTTP cache and the service worker answer repeats). Failures are not kept. */
function loadHeights(url: string): Promise<DecodedDemTile | null> {
  const held = heights.get(url);
  if (held) {
    keepHeights(url, held);
    return Promise.resolve(held);
  }
  let loading = heightsLoading.get(url);
  if (!loading) {
    loading = fetchTile(url)
      .then(blob => (blob ? decodeTerrarium(blob) : null))
      .then(data => {
        const tile = data ? { data, size: TERRAIN_TILE_SIZE } : null;
        if (tile) keepHeights(url, tile);
        return tile;
      })
      .catch(() => null)
      .finally(() => heightsLoading.delete(url));
    heightsLoading.set(url, loading);
  }
  return loading;
}

/** The tile at zoom `atZ` or the node's own, whichever is coarser, and where the node sits in it (u, v and span in 0..1). */
interface Within {
  readonly z: number;
  readonly x: number;
  readonly y: number;
  readonly u0: number;
  readonly v0: number;
  readonly span: number;
}
function within(z: number, x: number, y: number, atZ: number): Within {
  const shift = Math.max(0, z - atZ);
  const span = 1 / (1 << shift);
  const tx = x >> shift;
  const ty = y >> shift;
  return { z: z - shift, x: tx, y: ty, u0: (x - (tx << shift)) * span, v0: (y - (ty << shift)) * span, span };
}
/** The height tile of a node, shared by its neighbours. To zoom 14 it is finer than the mesh. The flat map reads zoom 10 too. */
const demZOf = (z: number): number => (z > 13 ? DEM_Z_MAX : z > 10 ? 10 : 6);
/** Those zooms, finest first. */
const DEM_ZOOMS = [DEM_Z_MAX, 10, 6];

interface SharedTexture {
  readonly key: string;
  readonly z: number;
  readonly tex: Promise<THREE.Texture | null>;
  refs: number;
}

interface QuadNode {
  readonly parent: QuadNode | null;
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
  /** The imagery tile the node holds a reference to. */
  sat: SharedTexture | null;
  /** The sharper one it waits for. */
  nextSat: SharedTexture | null;
  /** Shows the first cover's coarse imagery. */
  isBlurred: boolean;
  state: 'idle' | 'loading' | 'ready' | 'failed';
  /** Failed loads so far; sets the wait before the next. */
  tries: number;
  disposed: boolean;
  children: QuadNode[] | null;
  lastUsedFrame: number;
}

const nearestTo = (x: number, z: number) => (a: QuadNode, b: QuadNode): number =>
  Math.hypot(a.centerX - x, a.centerZ - z) - Math.hypot(b.centerX - x, b.centerZ - z);

interface QuadtreeTerrainOptions {
  readonly originLat: number;
  readonly originLon: number;
  readonly routeSpanM: number;
  /** One place at the origin: the view may open once the ground round it is sharp, with the rest still soft. */
  readonly isPlace?: boolean;
  readonly exaggeration: number;
  readonly online: boolean;
  readonly useTopo: boolean;
  /** Terrarium height tiles (512 px), `{z}/{x}/{y}` template. */
  readonly heightTiles: string;
  readonly imagery?: Route3DImagery | null;
  readonly maxAnisotropy: number;
  /** Screen size past which a 256 px tile splits into four, CSS px. */
  readonly splitPx: number;
  /** The host's own heights, read on each use: they can load after the view opens. */
  readonly fallbackElevation: () => ((lat: number, lon: number) => number | null) | null;
  /** The ground changed: `isNew` once a tile arrived, else only which tiles show. */
  readonly onChange?: (isNew: boolean) => void;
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
  return fetchTile(url, signal)
    .then(blob => (blob && !signal.aborted ? createImageBitmap(blob) : null))
    .catch(() => null);
}

function hasImageryAbove({ parent }: QuadNode): boolean {
  return !!parent && (parent.satTex !== null || hasImageryAbove(parent));
}

export class QuadtreeTerrain {
  readonly group = new THREE.Group();

  private readonly originLat: number;
  private readonly originLon: number;
  private readonly mPerDegLon: number;
  private readonly exaggeration: number;
  private readonly minZ: number;
  private readonly demTemplate: string;
  private imagery: Route3DImagery | null;
  private readonly satTextures = new Map<string, SharedTexture>();
  private readonly maxAnisotropy: number;
  private readonly splitPx: number;
  private readonly fallbackElevation: QuadtreeTerrainOptions['fallbackElevation'];
  private readonly onChange: (isNew: boolean) => void;
  private online: boolean;
  private readonly roots: QuadNode[] = [];
  private readonly abortCtrl = new AbortController();
  /** Waiting retries. One that comes due without a network stays for its return. */
  private readonly retries = new Map<() => void, ReturnType<typeof setTimeout>>();
  private readonly onOnline = (): void => {
    const due = [...this.retries];
    this.retries.clear();
    for (const [again, timer] of due) {
      clearTimeout(timer);
      again();
    }
  };

  /** The height tile, or none, under the last finest tile asked about: most queries fall in the same one. */
  private lastDem = { tx: -1, ty: -1, kept: -1, z: DEM_Z_MAX, dem: null as DecodedDemTile | null };
  private lastUpdateCam = new THREE.Vector3(Number.NaN, 0, 0);
  private needsQuadWalk = true;

  private readonly lastUpdateTurn = new THREE.Quaternion();
  private readonly frustum = new THREE.Frustum();
  private readonly viewProj = new THREE.Matrix4();
  private readonly box = new THREE.Box3();
  private frameIdx = 0;
  private pxPerRadian = 900;
  private inFlight = 0;
  private coverInFlight = 0;
  private hasFilled = false;
  /** The first fill leaves ground whose centre is this far from a place soft, m: the width of a zoom 10 tile. */
  private readonly softFromM: number;
  private hasCovered = false;
  /** The coarsest height tiles, held here so ground heights stay known however far the camera has flown. */
  private readonly rootHeights = new Map<string, DecodedDemTile>();
  /** Direction to the sun, and 1 in `w` where the ground shades itself: no atmosphere is drawn. */
  readonly sun = { value: new THREE.Vector4() };
  /** Counts height tiles as the ground takes them. */
  heightEpoch = 0;
  private readonly openedAt = performance.now();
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
    this.exaggeration = opts.exaggeration;
    this.online = opts.online;
    this.useTopo = opts.useTopo;
    this.demTemplate = opts.heightTiles;
    this.imagery = this.online ? (opts.imagery ?? null) : null;
    this.maxAnisotropy = opts.maxAnisotropy;
    this.splitPx = opts.splitPx;
    this.fallbackElevation = opts.fallbackElevation;
    this.onChange = opts.onChange ?? (() => {});
    this.sharedOverlayUniforms = {
      uOverlay: { value: null },
      uOverlayBounds: { value: new THREE.Vector4(0, 0, 1, 1) },
      uHasOverlay: { value: 0 },
      uOrigin: { value: new THREE.Vector3(this.originLon, this.originLat, this.mPerDegLon) }
    };

    this.minZ = 8;
    this.softFromM = opts.isPlace ? (360 / (1 << FILL_Z)) * EQUATOR_M_PER_DEGREE * Math.cos((opts.originLat * Math.PI) / 180) : Infinity;
    window.addEventListener('online', this.onOnline);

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
        this.roots.push(this.createNode(this.minZ, tx, ty));
      }
    }
    // The ground around the place loads first.
    this.roots.sort(nearestTo(0, 0));
  }

  /** The tile's topo picture, drawn from its heights. */
  private buildTopoTextureFor(node: QuadNode, dem: DecodedDemTile | null): THREE.CanvasTexture {
    const TSIZE = 128;
    const { u0: subU0, v0: subV0, span: subSpan } = within(node.z, node.x, node.y, demZOf(node.z));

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
    return topoTex;
  }

  private get maxZ(): number {
    return this.online ? Math.min(IMAGERY_Z_MAX, this.imagery?.deepest ?? 15) : 11;
  }

  get imageryUrl(): string | null {
    return this.imagery?.url ?? null;
  }

  /** Takes a network, and first imagery, that arrive after the view opens. Losing either keeps the loaded ground. */
  setSource(online: boolean, imagery: Route3DImagery | null): void {
    if (online && !this.online) {
      this.online = true;
      this.needsQuadWalk = true;
    }
    if (!online || !imagery || this.imagery) return;
    this.imagery = imagery;
    this.needsQuadWalk = true;
    const drape = (node: QuadNode) => {
      if (node.mesh) this.retrySat(node);
      node.children?.forEach(drape);
    };
    this.roots.forEach(drape);
  }

  setTopoMode(topo: boolean): void {
    if (this.useTopo === topo) return;
    this.useTopo = topo;
    const apply = (node: QuadNode) => {
      if (node.mat) {
        if (topo) node.topoTex ??= this.buildTopoTextureFor(node, heights.get(this.demUrlOf(node)) ?? null);
        this.applyMap(node);
      }
      if (node.children) node.children.forEach(apply);
    };
    this.roots.forEach(apply);
  }

  /** Drapes the host's canvas over the terrain. */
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

  private createNode(z: number, x: number, y: number, parent: QuadNode | null = null): QuadNode {
    const west = tileXToLon(x, z);
    const east = tileXToLon(x + 1, z);
    const north = tileYToLat(y, z);
    const south = tileYToLat(y + 1, z);
    const centerX = ((west + east) * 0.5 - this.originLon) * this.mPerDegLon;
    const centerZ = (this.originLat - (north + south) * 0.5) * EQUATOR_M_PER_DEGREE;
    const sizeM = Math.max(Math.abs((east - west) * this.mPerDegLon), Math.abs((north - south) * EQUATOR_M_PER_DEGREE));
    return {
      parent,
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
      sat: null,
      nextSat: null,
      isBlurred: false,
      state: 'idle',
      tries: 0,
      disposed: false,
      children: null,
      lastUsedFrame: this.frameIdx
    };
  }

  private demUrl(z: number, x: number, y: number): string {
    return formatTileUrl(this.demTemplate, z, x, y);
  }

  private demUrlOf(node: QuadNode): string {
    const at = within(node.z, node.x, node.y, demZOf(node.z));
    return this.demUrl(at.z, at.x, at.y);
  }

  /** The node's height tile; asked for offline too, since the service worker may hold it in a pack. */
  private getDemTile(node: QuadNode): Promise<DecodedDemTile | null> {
    return loadHeights(this.demUrlOf(node));
  }

  /** The imagery tile of a node: a 512 px tile covers four 256 px nodes, and nodes past `deepest` stretch their ancestor. */
  private satUrl(node: QuadNode, blur = 0): readonly [url: string, z: number] {
    const im = this.imagery!;
    const at = within(node.z, node.x, node.y, Math.min(im.deepest, node.z - blur - (im.size === 512 ? 1 : 0)));
    return [formatTileUrl(im.url, at.z, at.x, at.y), at.z];
  }

  /** One texture per imagery tile, shared by the nodes inside it and freed with the last of them. */
  private acquireSat(node: QuadNode, blur?: number): SharedTexture | null {
    if (!this.imagery) return null;
    const [key, z] = this.satUrl(node, blur);
    let shared = this.satTextures.get(key);
    if (!shared) {
      const tex = loadBitmap(key, this.abortCtrl.signal).then(bmp => {
        if (!bmp) {
          this.forgetSat(made);
          return null;
        }
        const t = new THREE.Texture(bmp);
        t.flipY = false;
        t.colorSpace = THREE.SRGBColorSpace;
        t.anisotropy = this.maxAnisotropy;
        t.needsUpdate = true;
        return t;
      });
      const made: SharedTexture = { key, z, tex, refs: 0 };
      shared = made;
      this.satTextures.set(key, made);
    }
    shared.refs++;
    return shared;
  }

  /** Lets the next node ask for the tile again. A newer load of the same tile stays. */
  private forgetSat(shared: SharedTexture): void {
    if (this.satTextures.get(shared.key) === shared) this.satTextures.delete(shared.key);
  }

  private releaseSat(shared: SharedTexture | null): void {
    if (!shared || --shared.refs > 0) return;
    this.forgetSat(shared);
    void shared.tex.then(t => {
      (t?.image as { close?: () => void } | undefined)?.close?.();
      t?.dispose();
    });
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
      return Math.max(0, dem.data[py * s + px]!);
    };
    const tx = fx - x0;
    const ty = fy - y0;
    return THREE.MathUtils.lerp(
      THREE.MathUtils.lerp(readPx(x0, y0), readPx(x1, y0), tx),
      THREE.MathUtils.lerp(readPx(x0, y1), readPx(x1, y1), tx),
      ty
    );
  }

  /** The camera and mesh need a position even where the terrain is missing. */
  sampleElevationM(lat: number, lon: number): number {
    return this.knownElevationM(lat, lon) ?? 500;
  }

  knownElevationM(lat: number, lon: number): number | null {
    const fx = lonToTileX(lon, DEM_Z_MAX);
    const fy = latToTileY(lat, DEM_Z_MAX);
    const tx = Math.floor(fx);
    const ty = Math.floor(fy);
    const last = this.lastDem;
    if (tx !== last.tx || ty !== last.ty || last.kept !== heightsKept) {
      // Tile coordinates halve with each zoom out.
      const held = (z: number) => {
        const url = this.demUrl(z, tx >> (DEM_Z_MAX - z), ty >> (DEM_Z_MAX - z));
        return heights.get(url) ?? this.rootHeights.get(url);
      };
      const z = DEM_ZOOMS.find(held) ?? DEM_Z_MAX;
      this.lastDem = { tx, ty, kept: heightsKept, z, dem: held(z) ?? null };
    }
    const { z, dem } = this.lastDem;
    // A held tile's coordinates are not negative.
    if (dem) return this.sampleFromDemTile(dem, (fx / 2 ** (DEM_Z_MAX - z)) % 1, (fy / 2 ** (DEM_Z_MAX - z)) % 1);
    const fb = this.fallbackElevation()?.(lat, lon);
    return fb !== null && fb !== undefined && Number.isFinite(fb) ? Math.max(0, fb) : null;
  }

  /** Runs `again` once `node`'s wait is over and there is a network. */
  private later(node: QuadNode, again: () => void): void {
    const due = () => {
      if (!navigator.onLine) return;
      this.retries.delete(again);
      again();
    };
    this.retries.set(again, setTimeout(due, RETRY_MS * 2 ** Math.min(RETRY_DOUBLINGS, node.tries++)));
  }

  /** Asks for the imagery of a node that shows without it, or with a coarser one. */
  private retrySat(node: QuadNode): void {
    if (this.disposed || node.disposed || node.nextSat || !this.imagery) return;
    const [url] = this.satUrl(node);
    if (node.sat?.key === url || absent.has(url)) return;
    const next = (node.nextSat = this.acquireSat(node)!);
    void next.tex.then(tex => {
      if (this.disposed || node.disposed) return;
      if (!tex) {
        this.releaseSat(next);
        this.later(node, () => {
          node.nextSat = null;
          this.retrySat(node);
        });
        return;
      }
      this.releaseSat(node.sat);
      node.sat = next;
      node.nextSat = null;
      node.satTex = tex;
      this.applyMap(node);
      this.onChange(false);
    });
  }

  /** Asks again for the heights of a node that shows the host's coarser ones, and redraws it with them. */
  private retryHeights(node: QuadNode): void {
    if (this.disposed || node.disposed || absent.has(this.demUrlOf(node))) return;
    void this.getDemTile(node).then(dem => {
      if (this.disposed || node.disposed) return;
      if (dem) this.build(node, dem, node.satTex);
      else this.later(node, () => this.retryHeights(node));
    });
  }

  /** Points a node's material at its imagery or its topo picture. */
  private applyMap(node: QuadNode): void {
    if (!node.mat) return;
    const sat = !this.useTopo && node.satTex !== null;
    node.mat.uniforms['uMap']!.value = sat ? node.satTex : (node.topoTex ?? node.satTex);
    node.mat.uniforms['uIsTopo']!.value = sat ? 0 : 1;
    const at = sat ? within(node.z, node.x, node.y, node.sat!.z) : null;
    node.mat.uniforms['uSub']!.value.set(at?.u0 ?? 0, at?.v0 ?? 0, at?.span ?? 1);
  }

  private ensureLoaded(node: QuadNode): void {
    if (this.disposed) return;
    if (node.state !== 'idle') return;
    // Near detail waits for the ridges beyond, but not for the last few.
    if (this.hasCovered && node.z > this.minZ && this.inFlight >= (node.z <= COVER_Z ? 24 : this.coverInFlight > 5 ? 0 : 12)) return;

    node.state = 'loading';
    this.inFlight++;
    if (node.z <= COVER_Z) this.coverInFlight++;

    node.isBlurred = !this.hasCovered;
    const sat = (node.sat = this.acquireSat(node, node.isBlurred ? COVER_BLUR : 0));
    const dropSat = () => {
      node.sat = null;
      this.releaseSat(sat);
    };
    /** `missing` are the tiles this load could not do without. */
    const fail = (missing: readonly string[]) => {
      node.state = 'failed';
      dropSat();
      this.needsQuadWalk = true;
      this.onChange(false);
      if (missing.some(url => absent.has(url))) return;
      this.later(node, () => {
        if (this.disposed || node.disposed) return;
        node.state = 'idle';
        this.ensureLoaded(node);
      });
    };

    const { imagery } = this;
    void Promise.all([this.getDemTile(node), sat?.tex ?? null])
      .finally(() => {
        this.inFlight--;
        if (node.z <= COVER_Z) this.coverInFlight--;
      })
      .then(([dem, satTex]) => {
        if (this.disposed || node.disposed) {
          this.needsQuadWalk = true;
          this.onChange(false);
          return;
        }
        // Imagery above stays in place of ground without it.
        const missing: string[] = [];
        if (!dem && !this.fallbackElevation()) missing.push(this.demUrlOf(node));
        if (!satTex && imagery && hasImageryAbove(node)) missing.push(sat!.key);
        if (missing.length > 0) {
          fail(missing);
          return;
        }
        if (!satTex) dropSat();
        this.build(node, dem, satTex);
        if (!satTex && imagery) this.later(node, () => this.retrySat(node));
        else if (!satTex) this.retrySat(node);
        if (!dem) this.later(node, () => this.retryHeights(node));
      })
      .catch(() => fail([]));
  }

  /** Draws a node from its heights, or the host's where `dem` is null, in place of what it drew before. */
  private build(node: QuadNode, dem: DecodedDemTile | null, satTex: THREE.Texture | null): void {
    const { u0: subU0, v0: subV0, span: subSpan } = within(node.z, node.x, node.y, demZOf(node.z));
    const rootUrl = dem && node.z === this.minZ ? this.demUrlOf(node) : null;
    if (rootUrl && this.rootHeights.get(rootUrl) !== dem) {
      this.rootHeights.set(rootUrl, dem!);
      heightsKept++;
    }
    if (dem && node.z <= COVER_Z) this.heightEpoch++;

    const segs = node.z >= 14 ? 20 : 24;
    const n = segs + 1;
    const innerVerts = n * n;
    const skirtVerts = n * 4;
    const positions = new Float32Array((innerVerts + skirtVerts) * 3);
    const normals = new Float32Array((innerVerts + skirtVerts) * 3);
    const uvs = new Float32Array((innerVerts + skirtVerts) * 2);

    const elevAt = (u: number, v: number, lat: number, lon: number): number => {
      const du = subU0 + u * subSpan;
      const dv = subV0 + v * subSpan;
      if (dem && du >= 0 && du <= 1 && dv >= 0 && dv <= 1) return this.sampleFromDemTile(dem, du, dv);
      // Past the height tile's edge its neighbour's heights keep the seam closed.
      return this.sampleElevationM(lat, lon);
    };

    const stepU = 1 / segs;
    const stepV = 1 / segs;
    const stepM = Math.max(4, node.sizeM / segs);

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
        const dzdx = (hE - hW) / (2 * stepM);
        const dzdz = (hS - hN) / (2 * stepM);
        const length = Math.hypot(dzdx, 1, dzdz);
        normals[idx * 3] = -dzdx / length;
        normals[idx * 3 + 1] = 1 / length;
        normals[idx * 3 + 2] = -dzdz / length;
      }
    }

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

    // Unlit linear colour: the aerial perspective lights it, and the sun does where the ground is drawn without it (uSun.w).
    // Imagery's dark ravines are lifted, so slopes lit by the sky alone never crush to black.
    const mat = new THREE.ShaderMaterial({
      uniforms: {
        uMap: { value: null },
        uIsTopo: { value: 0 },
        uSub: { value: new THREE.Vector3(0, 0, 1) },
        uOverlay: this.sharedOverlayUniforms.uOverlay,
        uOverlayBounds: this.sharedOverlayUniforms.uOverlayBounds,
        uHasOverlay: this.sharedOverlayUniforms.uHasOverlay,
        uOrigin: this.sharedOverlayUniforms.uOrigin,
        uSun: this.sun
      },
      vertexShader: /* glsl */ `
        uniform vec3 uSub;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        varying vec3 vNormalW;
        void main() {
          vNormalW = normal;
          vUv = uSub.xy + uv * uSub.z;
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
        uniform vec4 uSun;
        varying vec3 vNormalW;
        varying vec2 vUv;
        varying vec3 vWorldPos;
        void main() {
          vec4 base = texture2D(uMap, vUv);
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
          if (uSun.w > 0.5) base.rgb *= 0.6 + 0.7 * max(0.0, dot(normalize(vNormalW), uSun.xyz));
          gl_FragColor = vec4(base.rgb, 1.0);
          #include <colorspace_fragment>
        }
      `
    });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.visible = node.mesh?.visible ?? false;
    this.dropMesh(node);
    this.group.add(mesh);

    node.mesh = mesh;
    node.satTex = satTex;
    node.topoTex = topoTex;
    node.mat = mat;
    this.applyMap(node);
    node.state = 'ready';
    this.needsQuadWalk = true;
    this.onChange(true);
  }

  /** No ground came in the time it had. */
  get isBare(): boolean {
    return this.hasCovered && this.group.children.length === 0;
  }

  /** Ground has filled the view once. Ground away from a place may still be soft. */
  get isFilled(): boolean {
    return this.hasCovered || (this.hasFilled && this.group.children.length > 0);
  }

  /** Ground has covered the view once. Sharper tiles may still be on their way. */
  get isCovered(): boolean {
    return this.hasCovered;
  }

  /**
   * Shows the tiles the camera needs: a node splits once it spans more than `splitPx` screen pixels, so each draws its
   * imagery near one texel per pixel. Nodes outside the view stay coarse. `pxPerRadian` is the viewport height over
   * 2·tan(fov/2), CSS px.
   */
  update(camera: THREE.PerspectiveCamera, pxPerRadian: number): void {
    const cameraPos = camera.position;
    if (this.disposed) return;
    if (pxPerRadian !== this.pxPerRadian) {
      this.pxPerRadian = pxPerRadian;
      this.needsQuadWalk = true;
    }
    if (
      !this.needsQuadWalk &&
      this.inFlight === 0 &&
      cameraPos.distanceToSquared(this.lastUpdateCam) < 25 &&
      camera.quaternion.angleTo(this.lastUpdateTurn) < 0.01
    ) {
      return;
    }
    this.lastUpdateTurn.copy(camera.quaternion);
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(
      this.viewProj.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse)
    );
    this.lastUpdateCam.copy(cameraPos);
    this.needsQuadWalk = false;
    this.frameIdx++;

    const hideSubtree = (node: QuadNode) => {
      if (node.mesh) node.mesh.visible = false;
      if (node.children) node.children.forEach(hideSubtree);
    };

    const isShowable = (node: QuadNode): boolean => node.state === 'ready' || (node.children?.every(isShowable) ?? false);
    const isCovering = !this.hasCovered;

    const visit = (node: QuadNode) => {
      node.lastUsedFrame = this.frameIdx;
      // Nearest edge of the node, and the camera's height scaled to roughly its height above the ground.
      const half = node.sizeM / 2;
      const dist = Math.max(
        1,
        Math.hypot(
          Math.max(0, Math.abs(cameraPos.x - node.centerX) - half),
          Math.max(0, Math.abs(cameraPos.z - node.centerZ) - half),
          cameraPos.y * 0.65
        )
      );
      const isInView = this.inView(node);
      // The ground beside the view waits for the ground in it, unless a soft piece needs it to give way.
      if (!isInView && ((isCovering && (!this.hasFilled || node.z <= FILL_Z)) || (node.z === this.minZ && node.state === 'idle' && this.inFlight > 5))) return;
      // The flat map has usually read the four height tiles round the place, so those fill the view sharp.
      const isSoft = !this.hasFilled && Math.max(Math.abs(node.centerX), Math.abs(node.centerZ)) >= this.softFromM;
      const deepest = isSoft ? FILL_Z : isCovering ? COVER_Z : this.maxZ;
      // After the first cover, ground that comes into view shows whole before it splits.
      const canSplit = isCovering || node.children !== null || node.state === 'ready' || node.state === 'failed';
      const isSplit = canSplit && node.z < deepest && (node.sizeM / dist) * this.pxPerRadian > this.splitPx && isInView;
      if (isSplit) {
        if (!node.children) {
          node.children = [
            this.createNode(node.z + 1, node.x * 2, node.y * 2, node),
            this.createNode(node.z + 1, node.x * 2 + 1, node.y * 2, node),
            this.createNode(node.z + 1, node.x * 2, node.y * 2 + 1, node),
            this.createNode(node.z + 1, node.x * 2 + 1, node.y * 2 + 1, node)
          ];
        }
        const sortedKids = [...node.children].sort(nearestTo(cameraPos.x, cameraPos.z));
        // To COVER_Z every level loads at once and a split node stays unloaded; deeper, each level shows until the next.
        const isBelowCover = node.z >= COVER_Z;
        for (const kid of sortedKids) {
          kid.lastUsedFrame = this.frameIdx;
          if (isBelowCover) this.ensureLoaded(kid);
          else visit(kid);
        }
        if (node.children.every(isShowable)) {
          if (node.mesh) node.mesh.visible = false;
          if (isBelowCover) for (const kid of sortedKids) visit(kid);
          return;
        }
        // The children of an unloaded node show as they load, unless a loaded node above takes their place.
        if (!node.mesh && !node.children.some(k => k.state === 'failed')) return;
        for (const kid of sortedKids) hideSubtree(kid);
      }

      this.ensureLoaded(node);
      // Zoomed out before this node has loaded, its own children still show.
      if (!node.mesh && node.children?.every(isShowable)) {
        node.children.forEach(visit);
        return;
      }
      if (node.mesh) node.mesh.visible = true;
      // A split node is about to give way to its children, unless one failed.
      if (node.isBlurred && node.mesh && this.coverInFlight < 6 && !isCovering && (!isSplit || node.children!.some(k => k.state === 'failed'))) {
        node.isBlurred = false;
        this.retrySat(node);
      }
      if (node.children) for (const kid of node.children) hideSubtree(kid);
    };

    for (const root of this.roots) visit(root);
    const isLate = performance.now() - this.openedAt >= COVER_WAIT_MS;
    if (isCovering && (this.coverInFlight === 0 || isLate)) {
      // Without soft ground the fill is the whole cover.
      this.hasCovered = this.hasFilled || isLate || this.softFromM === Infinity;
      this.hasFilled = true;
      this.coverInFlight = 0;
      this.needsQuadWalk = true;
      this.onChange(true);
    }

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

  /** The node's column, sea level to the highest summit, meets the view. */
  private inView(node: QuadNode): boolean {
    const half = node.sizeM / 2;
    this.box.min.set(node.centerX - half, 0, node.centerZ - half);
    this.box.max.set(node.centerX + half, 9_000 * this.exaggeration, node.centerZ + half);
    return this.frustum.intersectsBox(this.box);
  }

  private disposeNode(node: QuadNode): void {
    if (node.children) {
      node.children.forEach(k => this.disposeNode(k));
      node.children = null;
    }
    node.disposed = true;
    this.dropMesh(node);
    this.releaseSat(node.sat);
    this.releaseSat(node.nextSat);
    node.sat = null;
    node.nextSat = null;
    node.satTex = null;
  }

  private dropMesh(node: QuadNode): void {
    if (node.mesh) {
      this.group.remove(node.mesh);
      node.mesh.geometry.dispose();
    }
    node.mat?.dispose();
    node.topoTex?.dispose();
    node.mesh = null;
    node.mat = null;
    node.topoTex = null;
  }

  dispose(): void {
    this.disposed = true;
    this.abortCtrl.abort();
    this.overlayTex?.dispose();
    this.overlayTex = null;
    this.roots.forEach(r => this.disposeNode(r));
    this.roots.length = 0;
    for (const { tex } of this.satTextures.values()) void tex.then(t => t?.dispose());
    this.satTextures.clear();
    this.rootHeights.clear();
    this.retries.forEach(clearTimeout);
    window.removeEventListener('online', this.onOnline);
  }
}
