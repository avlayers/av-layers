import { drawableFrames, ForecastCapacityError, seamInsertBefore, type MosaicBox, type PinnedBuild, type PreparationBudget, type SeriesWarmTarget } from '@av/client';
import { WindCapacityError, isTransientNumericError } from '@av/client/wind';
import { prepareGridGeometry, type GeographicBounds, type Grid, type GridGeometry } from '@av/contracts/geometry';
import { STATUS_UNAVAILABLE, type LayerId } from '@av/contracts/layers';
import { FIELD_ENCODINGS } from '@av/contracts/wind-data';
import type { Map } from 'maplibre-gl';
import type { ChannelView } from '../../channels/channel';
import type { LiftSurface } from '../../channels/lift-surface';
import { constrainedNetwork } from '../../platform/connection';
import { SelectionTrace } from '../../platform/trace';
import { DEFAULT_THEME, type MapTheme } from '../../themes/registry';
import { canHideSink, isLiftLayer } from '../../layers/registry';
import { layerOpacity, type OpacityChoices } from '../../stores/layer-opacity';
import { mapDeck } from '../map/map-deck';
import { onSettle } from '../map/settle';
import { exitTerrain } from '../map/terrain-view';
import { matches, sameOverlayState, type OverlayState, type RasterSelection } from '../../channels/overlay-state';
import { sampleCloud, type CloudSample } from './cloud-base-prep';
import { pooledMin, pooledPeak, sampleTexel, type TexelSample } from './lift-colour';
import { LiftMapLayer, type LiftMapLayerProps } from './lift-map-layer';
import type { NumericMapKind } from './numeric-kinds';
import { MAX_LAT, metresPerPixel as groundMetresPerPixel } from '../map/mercator';

/** Mosaics kept for the current build and view: the selected frame and its neighbours. */
export const LIFT_RETAINED_MOSAICS = 8;
/** Near frames loaded as mosaics after each reveal; the rest of the near frames are only warmed. */
const HORIZON_MOSAICS = 3;
/** Coarse mosaics kept for the current view: the first picture of a distant hour. */
const PREVIEW_MOSAICS = 64;
/** Previews draw from a level at least this many times coarser than the view's. */
const PREVIEW_COARSENING = 4;
/** Background loads of one kind in flight: near-hour mosaics and warms, or coarse previews. */
const WARM_CONCURRENCY = 4;
/** Earlier views whose mosaics are kept: a pan back restores them, and their hours stand in until the current view's load. */
const PARKED_VIEWS = 2;
/** The loaded box extends this share of the view past each edge, then out to the lattice. */
const VIEW_PAD = 0.2;

/** Where the lift map draws: the shared deck overlay in the app, a stub in tests. */
export interface LiftLayerHost {
  /** Draws `props`, or nothing for null; false when the map cannot host the layer. */
  show(props: Omit<LiftMapLayerProps, 'beforeId'> | null): boolean;
  /** The camera settled and no new mosaic is coming for it: a host that draws only the view draws the new one. */
  settle?(): void;
  destroy(): void;
}

export interface LiftMapOverlayOptions {
  budget?: PreparationBudget;
  theme?: MapTheme;
  opacity?: number;
  beforeReveal?: (selection: RasterSelection) => void;
  onSelectedPending?: (pending: boolean, selection: RasterSelection | null) => void;
  onPreviewsChanged?: () => void;
  host?: LiftLayerHost;
  /** Loads the host that colours on the CPU, used from the first time the GPU host fails (`cpu-lift-host.ts`). */
  cpuHost?: () => Promise<LiftLayerHost>;
  /** Evicts lower-priority offscreen caches (such as sky bitmaps) before failing or dropping fields. */
  relieveExternal?: (bytes: number) => boolean;
  /** Layers a Field switch would load next: their drawn hour is warmed once per view. */
  otherLayers?: () => readonly LayerId[];
  /** Shared budget bytes the wind horizon still needs, kept free of that warm. */
  protectedBytes?: () => number;
}

/** A camera view: the padded box loaded for it, the visible box and its resolution. */
export interface LiftView { bounds: GeographicBounds; padded: readonly [number, number, number, number]; visible: readonly [number, number, number, number]; metresPerPixel: number; key: string }
/** The value the numeric map shows at one place: same build, layer and hour as the map. */
export interface NumericReadout {
  readonly build: PinnedBuild;
  readonly layer: LayerId;
  readonly frame: string;
  /** In the layer descriptor's units; null unless `status` is valid. */
  readonly value: number | null;
  readonly status: 'valid' | 'no-lift' | 'unavailable' | 'outside';
  /** Read from a coarser level than the view's full detail. */
  readonly coarse: boolean;
  /** Read from a max-pooled level: the peak of the block under the point, unblended. */
  readonly peak?: true;
  /** Read from a min-pooled level: the minimum of the block under the point, unblended. */
  readonly floor?: true;
  /** A coarse star cell holds a hazard among rated cells. */
  readonly hazardNearby?: true;
  /** On a hatched star cell: the native cell under the point, its key and centre, to look its hazards up by. */
  readonly hazardCell?: { readonly key: string; readonly lat: number; readonly lon: number };
  /** Cloud base: the tier drawn under the point (`CLOUD_TIER_SHIFT` values) and the hilltop mark; `value` is the base, null on blue. */
  readonly cloudTier?: number;
  readonly hills?: boolean;
  /** The storm level of the rain drawn under the point (`PRECIP_STORM`, `PRECIP_LIGHTNING`), read from a coarse level when `coarse`. */
  readonly storm?: { readonly level: number; readonly coarse: boolean };
}


/** The mosaics of one view. */
interface ViewSet { view: LiftView; retained: globalThis.Map<string, MosaicBox>; previews: globalThis.Map<string, MosaicBox> }
/** `coarse` marks a preview mosaic shown until the selected frame's detail arrives; `group` is its kind's mosaic group. */
interface Shown { selection: RasterSelection; mosaic: MosaicBox; serial: number; key: string; coarse: boolean; group: string; announced?: boolean }
/** The layers the loaded mosaics serve: a kind, its group, and the layer its loads request. */
interface Family { kind: NumericMapKind; group: string; layer: LayerId }

/** The nearest of `size` cells to grid coordinate `value`. */
const clampCell = (value: number, size: number): number => Math.min(size - 1, Math.max(0, Math.round(value)));
const normalize = (lon: number) => lon - 360 * Math.floor((lon + 180) / 360);
const mapFrames = (build: PinnedBuild) => drawableFrames(build).map(frame => frame.id);

/** Rounds `value` down (`up` false) or up to a multiple of the largest power of two at or under `span / 16`. */
function snap(value: number, span: number, up: boolean): number {
  const cell = 2 ** Math.floor(Math.log2(span / 16));
  return (up ? Math.ceil(value / cell) : Math.floor(value / cell)) * cell;
}

/**
 * The camera's view and the box loaded for it: the view padded by `VIEW_PAD`, then snapped outward
 * to a lattice a sixteenth of the view or finer, with `metresPerPixel` at its centre rounded to a
 * quarter zoom level. Nearby cameras share a box, so a pan back finds its mosaics.
 */
export function liftViewOf(map: Pick<Map, 'getBounds' | 'getZoom' | 'getCenter'>): LiftView | null {
  const box = map.getBounds(), zoom = map.getZoom(), centre = map.getCenter();
  const west = box.getWest(), east = Math.max(west + 0.05, box.getEast());
  const south = Math.max(-MAX_LAT, box.getSouth()), north = Math.min(MAX_LAT, Math.max(south + 0.05, box.getNorth()));
  if (![west, east, south, north, zoom, centre.lat].every(Number.isFinite)) return null;
  const width = east - west, height = north - south, padLon = Math.min(30, width * VIEW_PAD), padLat = height * VIEW_PAD;
  const left = snap(west - padLon, width, false);
  const padded = [left, Math.max(-MAX_LAT, snap(south - padLat, height, false)), Math.min(left + 360, snap(east + padLon, width, true)), Math.min(MAX_LAT, snap(north + padLat, height, true))] as const;
  const bounds: GeographicBounds = padded[2] - padded[0] >= 360 ? [-180, padded[1], 180, padded[3]] : [normalize(padded[0]), padded[1], normalize(padded[2]) === -180 ? 180 : normalize(padded[2]), padded[3]];
  const exact = groundMetresPerPixel(centre.lat, zoom);
  const metresPerPixel = 2 ** (Math.round(Math.log2(exact) * 4) / 4);
  return { bounds, padded, visible: [west, south, east, north], metresPerPixel, key: `${bounds.map(value => value.toFixed(3)).join(',')}@${metresPerPixel.toPrecision(4)}` };
}

/** Whether mosaics loaded for `loaded` still serve `next`: it is inside the padded box at a similar scale. */
export function viewCovers(loaded: LiftView, next: LiftView): boolean {
  const ratio = next.metresPerPixel / loaded.metresPerPixel;
  if (!(ratio > 0.8 && ratio < 1.25)) return false;
  if (loaded.padded[2] - loaded.padded[0] >= 360) return next.visible[1] >= loaded.padded[1] && next.visible[3] <= loaded.padded[3];
  return [-360, 0, 360].some(shift => next.visible[0] + shift >= loaded.padded[0] && next.visible[2] + shift <= loaded.padded[2])
    && next.visible[1] >= loaded.padded[1] && next.visible[3] <= loaded.padded[3];
}

/** The visible box of `bounds` in mosaic texel coordinates (texel k spans k … k + 1). */
export function mosaicCrop(mosaic: MosaicBox, grid: Grid, bounds: readonly [number, number, number, number]): { x: number; y: number; width: number; height: number } | null {
  const geometry = prepareGridGeometry(grid), [west, south, east, north] = bounds, { stride } = mosaic;
  const texel = (lat: number, lon: number) => {
    const point = geometry.geographicToGrid(lat, normalize(lon));
    if (!point) return null;
    const node = (value: number) => stride === 1 ? value : (value - (stride - 1) / 2) / stride;
    return { x: node(point.x) - mosaic.originX + 0.5, y: node(point.y) - mosaic.originY + 0.5 };
  };
  const midLat = (south + north) / 2, midLon = (west + east) / 2;
  const left = texel(midLat, west), right = texel(midLat, east), top = texel(north, midLon), bottom = texel(south, midLon);
  if (!left || !right || !top || !bottom) return null;
  let x0 = left.x, x1 = right.x;
  if (grid.wrapLongitude) {
    const levelWidth = stride === 1 ? grid.width : Math.ceil(grid.width / stride);
    while (x1 <= x0) x1 += levelWidth;
    // The mosaic may sit on another world copy of the level.
    const shift = Math.round((mosaic.width / 2 - (x0 + x1) / 2) / levelWidth) * levelWidth;
    x0 += shift; x1 += shift;
  }
  const crop = { x: x0, y: top.y, width: x1 - x0, height: bottom.y - top.y };
  return crop.width && crop.height && [crop.x, crop.y, crop.width, crop.height].every(Number.isFinite) ? crop : null;
}

function deckHost(map: Map): LiftLayerHost {
  const owner = 'lift';
  const deck = mapDeck(map);
  let attached = false, last: Omit<LiftMapLayerProps, 'beforeId'> | null = null;
  const draw = () => {
    if (!attached) return;
    deck.setLayers(owner, last?.mosaic ? [new LiftMapLayer({ id: `av-${owner}-map`, ...last, beforeId: deck.interleaved ? seamInsertBefore(map) : undefined })] : []);
  };
  const restore = () => { if (!attached) return; deck.restore(); draw(); };
  map.on('style.load', restore);
  return {
    show(props) {
      last = props;
      if (!attached && props?.mosaic) attached = deck.attach(owner);
      draw();
      return attached || !props?.mosaic;
    },
    destroy() {
      map.off('style.load', restore);
      if (attached) deck.detach(owner);
      attached = false; last = null;
    }
  };
}

/**
 * The numeric map channel: layers drawn from numeric map-data mosaics on the GPU (on the CPU where its shader fails), each through
 * the `NumericMapKind` that draws it (lift, scalar fields). It keeps the selected mosaic and up to
 * `LIFT_RETAINED_MOSAICS` neighbours for the current build, mosaic group and view, so an hour,
 * MSL/AGL, theme or opacity change re-colours without a network request.
 *
 * Background loading follows the frame intent: the near frames (scrub neighbours, day targets) at
 * full detail, every other frame at the coarse preview level, and nothing while lift is hidden. A
 * frame with only its coarse mosaic shows that first, as `overview`, then swaps in detail.
 */
export class LiftMapOverlay implements LiftSurface {
  private requested: RasterSelection | null = null;
  private displayed: RasterSelection | null = null;
  /** Set on the layer, maybe not drawn yet. */
  private shown: Shown | null = null;
  /** The mosaic on screen. */
  private drawn: Shown | null = null;
  private build: PinnedBuild | null = null;
  private family: Family | null = null;
  private view: LiftView | null = null;
  private retained = new globalThis.Map<string, MosaicBox>();
  /** Earlier views of this build and group, most recent first. */
  private parked: ViewSet[] = [];
  /** Mosaics of an earlier view, build or group, released once nothing draws them. */
  private stale: MosaicBox[] = [];
  private readonly warmed = new Set<string>();
  private previews = new globalThis.Map<string, MosaicBox>();
  /** The coarse fill of distant frames runs: each settled preview load starts the next. */
  private chaining = false;
  private readonly failed = new Set<string>();
  /** Neither the deck layer nor the CPU host can draw here, so nothing will draw. */
  private hostFailed = false;
  /** Build, group, frame and view key of the selected load in flight. */
  private selectedFor = '';
  private intent: readonly string[] = [];
  /** How many leading intent frames load at full detail; the rest load at the preview level. */
  private near = 0;
  private selectedLoad: AbortController | null = null;
  private horizonLoad: AbortController | null = null;
  private prepareLoad: AbortController | null = null;
  private warmLoad: AbortController | null = null;
  private fieldLoad: { group: string; controller: AbortController } | null = null;
  /** Build and view whose `otherLayers` were warmed. */
  private othersWarmed = '';
  /** Coarse loads in flight, by frame. */
  private readonly previewLoads = new globalThis.Map<string, AbortController>();
  /** The coarse series fill for the current view, shared by every preview batch. */
  private previewSeries: Promise<void> | null = null;
  private previewSeriesAbort: AbortController | null = null;
  /** Frames covered by the in-flight `previewSeries`, so a shifted intent restarts it. */
  private previewSeriesFrames: Set<string> | null = null;
  /** Completed frames while the series fill is pending; null after it settles. */
  private previewSeriesReady: Set<string> | null = null;
  private readonly offSettle: () => void;
  private replacementFailed = false;
  /** The selected load, or the horizon walk, ran out of preparation memory. */
  private selectedLimited = false;
  private horizonLimited = false;
  /** Another surface is taking over: keep the scene, start nothing. */
  private held = false;
  private failure: 'frame' | 'transient' | null = null;
  private selectedPending = false;
  private pendingSelection: RasterSelection | null = null;
  private lastState: OverlayState | null = null;
  private serial = 0;
  private ramp: Uint8Array | null = null;
  private rampSerial = 0;
  private theme: MapTheme;
  private opacityTheme: MapTheme;
  private satelliteActive = false;
  private opacity: number;
  private choices: OpacityChoices | null = null;
  private visible = true;
  private ascentOnly = false;
  private readonly sample: TexelSample = { value: 0, noLiftWeight: 0, status: 0, share: 0, hazardNearby: false };
  private readonly cloudSample: CloudSample = { tier: 0, hills: false, base: 0 };
  private disposed = false;
  private host: LiftLayerHost;
  /** Keep the shared deck while terrain borrows its picture. A shader failure retires it. */
  private flatHost: LiftLayerHost | null;
  private hostVersion = 0;
  private readonly trace = new SelectionTrace();

  constructor(private readonly map: Map, private readonly kinds: readonly NumericMapKind[], private readonly onState: (state: OverlayState) => void, private readonly options: LiftMapOverlayOptions = {}) {
    this.theme = options.theme ?? DEFAULT_THEME;
    this.opacityTheme = this.theme;
    this.opacity = options.opacity ?? 1;
    this.host = this.flatHost = options.host ?? deckHost(map);
    map.on('terrain', this.terrainChanged);
    this.terrainChanged();
    this.offSettle = onSettle(map, this.settled);
  }

  get deviceUnavailable(): boolean { return this.hostFailed; }

  /** True when this map can never draw `layer` of `build`: no kind, map-data or grids, an unreadable format, or no deck layer. */
  unavailable(build: PinnedBuild, layer: LayerId): boolean {
    const { manifest } = build, kind = this.kindFor(layer);
    return !kind || this.hostFailed || !manifest.mapData || !kind.grid(build) || !manifest.surfaces.some(surface => surface.kind === 'native') || kind.source.unsupported(manifest.buildId);
  }

  select(build: PinnedBuild, layer: LayerId, frame: string): void {
    if (this.disposed) return;
    const kind = this.kindFor(layer);
    if (build.expiresAtMs <= Date.now() || !kind) { this.clear(); return; }
    const group = kind.group(layer);
    // Keep a matching cache fill through resetBuild so the foreground preview joins and promotes it.
    if (this.fieldLoad && (this.fieldLoad.group !== group || this.build !== build || this.requested?.frame !== frame)) this.cancel('field');
    if (this.build !== build || this.family?.group !== group) this.resetBuild(build, { kind, group, layer });
    const selection = { build, layer, frame };
    this.requested = selection; this.replacementFailed = this.selectedLimited = this.held = false; this.failure = null;
    this.view ??= liftViewOf(this.map);
    const shown = this.shown, key = this.view?.key;
    if (shown && !shown.coarse && matches(shown.selection, selection) && shown.key === key) {
      this.cancel('selected');
      if (this.drawn === shown) { this.trace.shown(selection); if (!this.horizonLoad) this.warmHorizon(); }
      this.emit(); return;
    }
    const mosaic = this.mosaicFor(frame);
    if (mosaic) { this.cancel('selected'); this.reveal(selection, mosaic); return; }
    // The same hour's coarse mosaic, or its mosaic from an earlier view, stands in until detail arrives; another hour never does.
    // A sharper picture of this hour from the previous view stays up instead.
    const coarse = this.drawnFrame(build, frame) ? undefined : this.previews.get(frame) ?? this.parkedMosaic(frame);
    if (coarse && !(shown?.coarse && shown.mosaic === coarse && matches(shown.selection, selection) && shown.key === key)) this.reveal(selection, coarse, true);
    // The load in flight serves its whole group (lift's MSL and AGL), so a repeat or a select within the group keeps it.
    if (this.selectedLoad && this.selectedFor === `${build.manifest.buildId}|${group}|${frame}|${key}`) { this.emit(); return; }
    this.loadSelected(selection);
  }

  /** Stops every load and keeps the mosaics, for while another surface takes over or the Field is hidden. */
  hold(): void {
    this.held = true; this.chaining = false;
    this.cancel('selected'); this.cancel('horizon'); this.cancel('prepare'); this.cancel('preview'); this.cancel('field');
    this.requested = this.displayed;
    this.emit();
  }

  isPrepared(build: PinnedBuild, layer: LayerId, frame: string): boolean {
    return !this.disposed && build === this.build && this.inFamily(layer) && !!this.mosaicFor(frame);
  }

  prepare(layer: LayerId, frame: string): void | (() => void) {
    const build = this.build, view = this.view, family = this.family;
    if (this.disposed || !build || !view || !family) return;
    if (!this.inFamily(layer)) return this.warmField(build, view, layer, frame);
    if (this.mosaicFor(frame) || !mapFrames(build).includes(frame)) return;
    this.cancel('prepare');
    const controller = this.prepareLoad = new AbortController();
    void family.kind.source.load({ build, layer: family.layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background', signal: controller.signal }).then(result => {
      if (this.prepareLoad === controller) this.prepareLoad = null;
      if (result === 'unavailable') return;
      if (controller.signal.aborted || this.disposed || this.build !== build || this.family !== family || this.view !== view) { result.release(); return; }
      this.retain(frame, result); this.emit();
    }, () => { if (this.prepareLoad === controller) this.prepareLoad = null; });
  }

  /** True when the selected hour failed on the network or a deadline and can retry automatically. */
  get retryable(): boolean {
    return !this.disposed && !this.held && !!this.requested && this.replacementFailed && this.failure === 'transient' && !this.selectedLimited && !this.hostFailed && !this.selectedLoad;
  }

  /** Loads the selected hour again after a passing failure (network, timeout, memory): the app calls it once online or shown. */
  retry(): void {
    const selection = this.requested;
    if (this.disposed || this.held || !selection || !this.replacementFailed || this.failure !== 'transient' || this.hostFailed || this.selectedLoad) return;
    if (selection.build.expiresAtMs <= Date.now()) { this.clear(); return; }
    this.failed.delete(selection.frame);
    this.loadSelected(selection);
  }

  preferPreviewFrames(frames: readonly string[], near = frames.length): void {
    if (near === this.near && frames.length === this.intent.length && frames.every((frame, index) => frame === this.intent[index])) return;
    this.intent = [...frames]; this.near = near;
    // If a coarse series fill is in flight for an earlier intent, restart it for the shifted window.
    if (this.previewSeries && this.previewSeriesFrames && this.previewFrames().some(frame => !this.previewSeriesFrames!.has(frame))) {
      this.previewSeriesAbort?.abort();
      this.previewSeriesAbort = null;
      this.previewSeries = null;
      this.previewSeriesFrames = null;
      this.previewSeriesReady = null;
    }
    // Held, the intent waits for the next select.
    if (this.drawn && !this.held) this.warmHorizon();
  }

  refresh(): void {
    if (this.build && this.build.expiresAtMs <= Date.now()) this.clear();
  }

  update(view: ChannelView): void {
    const opacityTheme = view.opacityTheme ?? view.theme, sat = Boolean(view.satelliteActive);
    const visible = view.liftVisible && !view.peeking, shownAgain = visible && !this.visible, choices = view.opacityChoices ?? null;
    const opacityChanged = visible !== this.visible || view.opacity !== this.opacity || choices !== this.choices
      || opacityTheme !== this.opacityTheme || sat !== this.satelliteActive;
    this.opacityTheme = opacityTheme; this.satelliteActive = sat;
    this.setTheme(view.theme);
    if (view.ascentOnly !== this.ascentOnly) {
      this.ascentOnly = view.ascentOnly;
      if (this.family && canHideSink(this.family.layer)) { this.render(); this.options.onPreviewsChanged?.(); }
    }
    if (!opacityChanged) return;
    this.visible = visible; this.choices = choices;
    // Hidden lift keeps the selected frame (it sets the hour other channels show) and warms nothing.
    if (!visible) {
      this.cancel('horizon'); this.cancel('preview'); this.cancel('field'); this.chaining = false;
      if (this.warmLoad) { this.cancel('warm'); this.othersWarmed = ''; }
    }
    this.setOpacity(view.opacity);
    if (shownAgain && this.drawn && !this.held) { this.warmOthers(); this.warmHorizon(); }
  }

  setOpacity(value: number): void {
    this.opacity = value;
    this.render();
  }

  setTheme(theme: MapTheme): void {
    if (this.theme === theme || this.disposed) return;
    this.theme = theme;
    if (!this.satelliteActive) this.opacityTheme = theme;
    this.render();
    if (this.previews.size || this.retained.size) this.options.onPreviewsChanged?.();
  }

  relievePressure(requiredBytes = 1): boolean {
    let freed = 0;
    while (freed < requiredBytes && this.parked.length) freed += this.dropParked();
    const parked = freed;
    for (const [frame, mosaic] of [...this.previews]) {
      if (freed >= requiredBytes) break;
      if (this.inUse(mosaic)) continue;
      this.previews.delete(frame); mosaic.release(); freed += mosaic.bytes;
    }
    for (const mosaic of [...this.stale]) {
      if (freed >= requiredBytes || this.inUse(mosaic)) continue;
      this.stale = this.stale.filter(item => item !== mosaic); mosaic.release(); freed += mosaic.bytes;
    }
    for (const [frame, mosaic] of [...this.retained]) {
      if (freed >= requiredBytes) break;
      if (this.inUse(mosaic)) continue;
      this.retained.delete(frame); mosaic.release(); freed += mosaic.bytes;
    }
    // Evicted previews are not fetched again until the view or build changes.
    if (freed > parked) this.chaining = false;
    if (freed) { this.options.onPreviewsChanged?.(); this.emit(); }
    return freed > 0;
  }

  clear(): void {
    this.cancel('selected'); this.cancel('horizon'); this.cancel('prepare'); this.cancel('preview'); this.cancel('field'); this.cancel('warm');
    const mosaics = new Set([...this.retained.values(), ...this.previews.values(), ...this.parkedMosaics(), ...this.stale, ...(this.shown ? [this.shown.mosaic] : []), ...(this.drawn ? [this.drawn.mosaic] : [])]);
    this.retained.clear(); this.previews.clear(); this.parked = []; this.warmed.clear(); this.failed.clear(); this.chaining = false; this.stale = []; this.othersWarmed = '';
    this.requested = this.displayed = this.shown = this.drawn = null;
    this.build = null; this.family = null; this.view = null; this.intent = [];
    this.replacementFailed = this.selectedLimited = this.horizonLimited = this.held = false;
    this.trace.clear();
    this.render();
    for (const mosaic of mosaics) mosaic.release();
    this.emit();
  }

  destroy(): void {
    if (this.disposed) return;
    this.clear();
    this.disposed = true;
    this.offSettle();
    this.map.off('terrain', this.terrainChanged);
    this.host.destroy();
    if (this.flatHost !== this.host) this.flatHost?.destroy();
    for (const kind of this.kinds) kind.source.dispose();
  }

  /** The camera stopped or paused: keeps the mosaics that still cover it, or changes to its view. */
  private readonly settled = (): void => {
    if (this.disposed) return;
    const next = liftViewOf(this.map);
    if (!next) return;
    if (this.view && viewCovers(this.view, next)) {
      this.host.settle?.();
      if (this.requested && !this.held && !this.horizonLoad && !this.selectedLoad && !this.previewLoads.size) this.warmHorizon();
      return;
    }
    const widened = !!this.view && next.metresPerPixel > this.view.metresPerPixel;
    this.changeView(next);
    this.options.onPreviewsChanged?.();
    // Held or idle: a later select loads this view, and the shown mosaic stays meanwhile. Otherwise the new mosaic redraws the view.
    if (!this.requested || this.held) { this.host.settle?.(); return; }
    const mosaic = this.mosaicFor(this.requested.frame);
    if (mosaic) { this.cancel('selected'); this.reveal(this.requested, mosaic); return; }
    this.loadSelected(this.requested, widened);
  };

  /** Parks the current view's mosaics and takes up `next`'s, restoring a parked view that covers it. */
  private changeView(next: LiftView): void {
    this.cancel('horizon'); this.cancel('prepare'); this.cancel('preview'); this.cancel('warm'); this.cancel('field');
    if (this.view && (this.retained.size || this.previews.size)) this.parked.unshift({ view: this.view, retained: this.retained, previews: this.previews });
    const index = this.parked.findIndex(set => viewCovers(set.view, next)), restored = index < 0 ? null : this.parked.splice(index, 1)[0]!;
    this.view = restored?.view ?? next;
    this.retained = restored?.retained ?? new globalThis.Map(); this.previews = restored?.previews ?? new globalThis.Map();
    this.warmed.clear(); this.failed.clear(); this.chaining = false; this.horizonLimited = false;
    for (const set of this.parked.splice(PARKED_VIEWS)) this.stale.push(...set.retained.values(), ...set.previews.values());
    this.releaseStale();
  }

  /** Releases the oldest parked view and returns the bytes it freed. */
  private dropParked(): number {
    const set = this.parked.pop()!;
    let freed = 0;
    for (const mosaic of [...set.retained.values(), ...set.previews.values()]) { if (!this.inUse(mosaic)) freed += mosaic.bytes; this.stale.push(mosaic); }
    this.releaseStale();
    return freed;
  }

  /** Whether background work may reserve `bytes`, after giving up parked views for it. */
  private hasRoom(bytes: number): boolean {
    const budget = this.options.budget;
    if (!budget) return true;
    while (!budget.canReserve(bytes, 'background') && this.parked.length) this.dropParked();
    return budget.canReserve(bytes, 'background');
  }

  private parkedMosaics(): MosaicBox[] { return this.parked.flatMap(set => [...set.retained.values(), ...set.previews.values()]); }

  /** An earlier view's mosaic of `frame` that reaches into the current view. */
  private parkedMosaic(frame: string): MosaicBox | undefined {
    const visible = liftViewOf(this.map)?.visible;
    if (!visible) return undefined;
    const overlaps = (set: ViewSet) => set.view.padded[1] < visible[3] && set.view.padded[3] > visible[1]
      && [-360, 0, 360].some(shift => set.view.padded[0] < visible[2] + shift && set.view.padded[2] > visible[0] + shift);
    for (const set of this.parked) if (overlaps(set)) { const mosaic = set.retained.get(frame) ?? set.previews.get(frame); if (mosaic) return mosaic; }
    return undefined;
  }

  /** Starts over for a new build or mosaic group; what is on screen stays until the new selection draws. */
  private resetBuild(build: PinnedBuild, family: Family): void {
    this.cancel('horizon'); this.cancel('prepare'); this.cancel('preview');
    this.stale.push(...this.retained.values(), ...this.previews.values(), ...this.parkedMosaics());
    this.retained.clear(); this.previews.clear(); this.parked = []; this.warmed.clear(); this.failed.clear(); this.chaining = false;
    this.build = build; this.family = family; this.selectedLimited = this.horizonLimited = false;
    this.releaseStale();
  }

  /** The mosaic on screen, its layer, hour, whether it is a coarse preview, its grid and grid geometry, or null. */
  scene(): { mosaic: MosaicBox; layer: LayerId; build: PinnedBuild; frame: string; coarse: boolean; grid: Grid; geometry: GridGeometry } | null {
    const drawn = this.drawn, layer = drawn?.selection.layer, grid = layer && this.kindFor(layer)?.grid(drawn.selection.build);
    return drawn && layer && grid ? { mosaic: drawn.mosaic, layer, build: drawn.selection.build, frame: drawn.selection.frame, coarse: drawn.coarse, grid, geometry: prepareGridGeometry(grid) } : null;
  }

  /**
   * The value the map draws at (`lat`, `lon`), read from the mosaic on screen with no request: the
   * same blend of neighbouring texels as the shader (`sampleTexel`), so the readout matches the
   * colour under the pointer. On a max-pooled level a valid reading is the peak of the block under
   * the point (`peak`) instead of the blend. Null while nothing is on screen or lift is hidden.
   */
  readAt(lat: number, lon: number): NumericReadout | null {
    const drawn = this.drawn;
    if (!drawn || !this.visible || this.disposed) return null;
    const { build, layer, frame } = drawn.selection, kind = this.kindFor(layer), grid = kind?.grid(build);
    if (!kind || !grid) return null;
    const geometry = prepareGridGeometry(grid), base = { build, layer, frame, coarse: drawn.coarse }, outside = { ...base, value: null, status: 'outside' as const };
    const point = geometry.geographicToGrid(lat, normalize(lon)), { mosaic } = drawn, { stride } = mosaic;
    // Area averages cannot supply a point ceiling, even when this level fills the settled view.
    if (isLiftLayer(layer) && stride > 1) return null;
    // Projections extend past the grid, so its edges bound the coverage: half a cell beyond the outer nodes, or the last whole block a pooled level draws.
    const edge = (cells: number) => Math.ceil(cells / stride) * stride - 0.5;
    if (!point || point.y < -0.5 || point.y > edge(grid.height) || (!grid.wrapLongitude && (point.x < -0.5 || point.x > edge(grid.width)))) return outside;
    // Texel coordinates as `mosaicCrop` builds them: texel k spans k … k + 1.
    const node = (value: number) => stride === 1 ? value : (value - (stride - 1) / 2) / stride;
    let x = node(point.x) - mosaic.originX + 0.5;
    const y = node(point.y) - mosaic.originY + 0.5;
    if (grid.wrapLongitude && (x < 0 || x > mosaic.width)) {
      const levelWidth = stride === 1 ? grid.width : Math.ceil(grid.width / stride);
      x = ((x % levelWidth) + levelWidth) % levelWidth;
    }
    // Inside the grid but past the loaded crop (a pan ahead of the next one): not drawn yet, so unknown, not outside.
    if (!(x >= 0 && y >= 0 && x <= mosaic.width && y <= mosaic.height)) return null;
    const picture = kind.picture(mosaic, layer, grid, this.theme, this.ascentOnly), sample = this.sample;
    if (!sampleTexel(picture, x, y, sample)) return { ...base, value: null, status: sample.status === STATUS_UNAVAILABLE ? 'unavailable' : 'outside' };
    if (picture.cloud) {
      // As the map draws it: blue has no base.
      const { tier, hills, base: metres } = sampleCloud(picture.cloud, x, y, this.cloudSample);
      return { ...base, status: 'valid', value: tier ? metres : null, cloudTier: tier, hills };
    }
    // As the shader: mostly no-lift texels draw as no lift, and hidden non-positive values draw nothing.
    // Sink an up/down layer hides is still a reading, not an unevaluated cell.
    if (sample.noLiftWeight > 0.5 || (picture.hideNonPositive && sample.value <= 0 && !canHideSink(layer))) {
      const cx = grid.wrapLongitude ? ((Math.round(point.x) % grid.width) + grid.width) % grid.width : clampCell(point.x, grid.width), cy = clampCell(point.y, grid.height), centre = picture.hazardShare ? geometry.gridToGeographic(cx, cy) : null;
      return { ...base, value: null, status: 'no-lift', ...centre ? { hazardCell: { key: `${cx},${cy}`, lat: centre.lat, lon: centre.lon } } : {} };
    }
    // A max- or min-pooled level holds each block's extremum: read the block under the point, unblended, and mark it.
    const aggregate = stride > 1 ? FIELD_ENCODINGS[layer]?.aggregate : undefined;
    const peak = aggregate === 'max' ? pooledPeak(picture, x, y) : null;
    if (peak !== null) return { ...base, status: 'valid', value: peak / picture.scale, peak: true };
    const floor = aggregate === 'min' ? pooledMin(picture, x, y) : null;
    if (floor !== null) return { ...base, status: 'valid', value: floor / picture.scale, floor: true };
    return { ...base, coarse: base.coarse || aggregate === 'cover' || aggregate === 'mean', status: 'valid', value: sample.value / picture.scale, ...sample.share > 0 || sample.hazardNearby ? { hazardNearby: true as const } : {} };
  }

  private kindFor(layer: LayerId): NumericMapKind | null {
    return this.kinds.find(kind => kind.draws(layer)) ?? null;
  }

  /** Whether the loaded mosaics serve `layer`. */
  private inFamily(layer: LayerId): boolean {
    const family = this.family;
    return !!family && family.kind.draws(layer) && family.kind.group(layer) === family.group;
  }

  /** Whether the map already shows `frame` of `build` from the current group at any level, in this view or the last. */
  private drawnFrame(build: PinnedBuild, frame: string): boolean {
    const drawn = this.drawn;
    return drawn?.selection.build === build && drawn.selection.frame === frame && drawn.group === this.family?.group;
  }

  /** The current view's mosaic for `frame`, if loaded. */
  private mosaicFor(frame: string): MosaicBox | null {
    const retained = this.retained.get(frame);
    if (retained) return retained;
    const shown = this.shown;
    return shown && !shown.coarse && shown.selection.build === this.build && shown.group === this.family?.group && shown.selection.frame === frame && shown.key === this.view?.key ? shown.mosaic : null;
  }

  /** `widened` (a zoom out) loads the coarse level first even over this hour's picture, which no longer fills the view. */
  private loadSelected(selection: RasterSelection, widened = false): void {
    const view = this.view, family = this.family;
    this.cancel('selected');
    this.replacementFailed = this.selectedLimited = false; this.failure = null;
    if (!view || !family) { this.replacementFailed = true; this.failure = 'transient'; this.emit(); return; }
    const controller = this.selectedLoad = new AbortController(), { build, frame } = selection;
    this.selectedFor = `${build.manifest.buildId}|${family.group}|${frame}|${view.key}`;
    this.emit();
    if (this.visible && (widened || !this.drawnFrame(build, frame)) && !this.previews.has(frame) && this.canAdmitPreview() && !constrainedNetwork()) this.loadCoarseFirst(selection, view, family, controller.signal);
    family.kind.source.load({ build, layer: family.layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'foreground', signal: controller.signal }).then(result => {
      if (this.selectedLoad !== controller || this.disposed) { if (result !== 'unavailable') result.release(); return; }
      this.cancel('selected');
      // A frame this view cannot draw (missing, past the byte cap); `unavailable` says when the whole build is.
      if (result === 'unavailable') {
        this.replacementFailed = true; this.failure = 'frame'; this.failed.add(frame);
        // Another layer's picture must not stay on screen under this layer's legend.
        if (this.shown && this.shown.group !== family.group) this.dropOtherGroup();
        this.emit(); this.warmHorizon(); return;
      }
      this.retain(frame, result, view.key);
      // Every other select aborts this load, so `requested` is still this build and frame.
      this.reveal(this.requested ?? selection, result);
    }, (error: unknown) => {
      if (this.selectedLoad !== controller || controller.signal.aborted) return;
      this.cancel('selected');
      // Only transient failures can retry.
      const capacity = error instanceof WindCapacityError || error instanceof ForecastCapacityError;
      // Offscreen sky bitmaps and parked views give way to the hour on screen.
      if (capacity && this.options.relieveExternal?.(2 * 1024 * 1024)) { this.loadSelected(selection, widened); return; }
      if (capacity && this.parked.length) { while (this.parked.length) this.dropParked(); this.loadSelected(selection, widened); return; }
      if (capacity) this.selectedLimited = true;
      this.replacementFailed = true; this.failure = capacity || isTransientNumericError(error) ? 'transient' : 'frame'; this.failed.add(frame);
      if (this.shown && this.shown.group !== family.group) this.dropOtherGroup();
      this.emit();
      if (!capacity) this.warmHorizon();
    });
  }

  /**
   * Loads the selected frame's preview level beside its detail load, about a sixteenth of the
   * cells, and shows it as `overview` if it lands while detail is still loading.
   */
  private loadCoarseFirst(selection: RasterSelection, view: LiftView, family: Family, detail: AbortSignal): void {
    const { build, frame } = selection;
    if (this.previewLoads.has(frame)) return;
    // The selected preview also owns the warmup until detail or a new selection retires it.
    const controller = this.fieldLoad?.controller ?? new AbortController();
    this.fieldLoad = null;
    this.previewLoads.set(frame, controller);
    const forget = () => this.previewLoads.get(frame) === controller && this.previewLoads.delete(frame);
    detail.addEventListener('abort', () => { forget(); controller.abort(); }, { once: true });
    void family.kind.source.load({ build, layer: family.layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, coarsen: PREVIEW_COARSENING, priority: 'foreground', signal: controller.signal }).then(result => {
      if (!forget() || this.disposed || this.build !== build || this.family !== family || this.view !== view) { if (result !== 'unavailable') result.release(); return; }
      if (result !== 'unavailable') {
        this.retainPreview(frame, result);
        if (this.selectedLoad?.signal === detail && this.requested?.build === build && this.requested.frame === frame) this.reveal(this.requested, result, true);
        this.options.onPreviewsChanged?.(); this.emit();
      }
      this.continueChain();
    }, () => { if (forget()) this.continueChain(); });
  }

  private reveal(selection: RasterSelection, mosaic: MosaicBox, coarse = false): void {
    const serial = ++this.serial;
    this.shown = { selection, mosaic, serial, key: this.view?.key ?? '', coarse, group: this.family?.group ?? '' };
    this.trace.mark('av:uploaded', selection, this.view?.key);
    const hosted = this.render();
    if (!hosted) this.hostFailure();
    // An empty view draws nothing, so nothing would report it drawn, also while the CPU host loads.
    if (!mosaic.width || !mosaic.height) { if (!this.hostFailed) this.drew(serial); }
    else if (hosted) this.emit();
  }

  /** Keep deck's last picture on screen until its native replacement is ready to drape. */
  async prepareTerrain(signal: AbortSignal): Promise<void> {
    const { cpuLiftHost } = await import('./cpu-lift-host');
    if (signal.aborted || this.disposed || !this.flatHost || this.host !== this.flatHost) return;
    await new Promise<void>(ready => {
      const host = cpuLiftHost(this.map, undefined, ready);
      this.hostVersion++;
      this.host = host;
      signal.addEventListener('abort', () => {
        if (this.host === host) this.terrainChanged();
        ready();
      }, { once: true });
      if (!this.render()) this.hostFailure();
    });
    if (!signal.aborted && this.map.getTerrain()?.exaggeration === 0) this.flatHost?.show(null);
  }

  /** The deck mesh sits at sea level. MapLibre drapes its native image over terrain. */
  private readonly terrainChanged = (): void => {
    const terrain = this.map.getTerrain();
    // The level mesh starts before the drape is ready. prepareTerrain owns that handoff.
    if (!this.flatHost || this.disposed || terrain?.exaggeration === 0) return;
    if (terrain) {
      this.flatHost.show(null);
      if (this.host === this.flatHost) void this.loadCpu();
    } else if (this.host !== this.flatHost) {
      this.hostVersion++;
      this.host.destroy();
      this.host = this.flatHost;
      // Deck reports each serial once. Its acknowledgement may have arrived during preparation.
      if (this.shown && this.shown !== this.drawn) this.shown.serial = ++this.serial;
      if (!this.render()) this.hostFailure();
    }
  };

  /** Only a real deck failure uses the device fallback. A cancelled import must never touch a newer image source. */
  private async loadCpu(fallback?: () => Promise<LiftLayerHost>): Promise<void> {
    const version = ++this.hostVersion;
    const current = () => !this.disposed && this.hostVersion === version;
    this.host = { show: () => true, destroy() {} };
    try {
      if (fallback) {
        const host = await fallback();
        if (!current()) { host.destroy(); return; }
        this.host = host;
      } else {
        const { cpuLiftHost } = await import('./cpu-lift-host');
        if (!current()) return;
        this.host = cpuLiftHost(this.map);
      }
    } catch { if (current()) this.hostFailure(); return; }
    if (!this.render()) this.hostFailure();
  }

  /** Try the CPU host once before reporting an unsupported device. */
  private hostFailure(): void {
    if (this.disposed || this.hostFailed) return;
    if (this.flatHost && this.host !== this.flatHost) { exitTerrain(this.map); return; }
    const load = this.flatHost && this.options.cpuHost;
    this.flatHost = null;
    if (!load) { this.hostFailed = true; this.replacementFailed = true; this.emit(); return; }
    this.host.destroy();
    void this.loadCpu(load);
  }

  /** Deck needs wind and sky before its draw. Terrain keeps the previous hour until the new image uploads. */
  private announce(shown: Shown): void {
    if (shown.announced) return;
    shown.announced = true;
    this.options.beforeReveal?.(shown.selection);
  }

  private drew(serial: number): void {
    const shown = this.shown;
    if (this.disposed || !shown || shown.serial !== serial || this.drawn === shown) return;
    this.announce(shown);
    const previous = this.drawn;
    this.drawn = shown; this.displayed = shown.selection;
    if (this.held) this.requested = shown.selection;
    if (previous && !this.stale.includes(previous.mosaic)) this.stale.push(previous.mosaic);
    this.releaseStale();
    if (shown.coarse) { this.emit(); return; }
    this.trace.idle();
    this.emit();
    if (!this.held) { this.warmOthers(); this.warmHorizon(); }
  }

  /** A Field press or hover warms only its first picture, leaving every mosaic to the active group. */
  private warmField(build: PinnedBuild, view: LiftView, layer: LayerId, frame: string) {
    if (build.fromDevice || frame !== this.requested?.frame || this.selectedLoad || this.replacementFailed || this.held || !this.visible || !this.drawn || this.drawn.coarse
      || globalThis.navigator?.onLine === false || constrainedNetwork() || this.unavailable(build, layer)) return;
    const kind = this.kindFor(layer)!, group = kind.group(layer);
    if (this.fieldLoad?.group === group) return;
    this.cancel('field');
    if (!this.canWarmFields(this.drawn.mosaic.bytes)) return;
    const controller = new AbortController();
    const load = this.fieldLoad = { group, controller };
    const done = () => { if (this.fieldLoad === load) this.fieldLoad = null; };
    void kind.source.warm({
      build, layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, coarsen: PREVIEW_COARSENING, priority: 'background', preferBackground: true, signal: controller.signal
    }).then(done, done);
    return () => { if (this.fieldLoad === load) this.cancel('field'); };
  }

  private canWarmFields(bytes: number): boolean {
    const { budget, protectedBytes } = this.options;
    return !budget || budget.canReserve(bytes + (protectedBytes?.() ?? 0), 'background');
  }

  /**
   * Fetches the drawn hour of `otherLayers` into the chunk cache, at the two levels a switch loads, once per build and view,
   * before this view's horizon walk; so a Field switch draws from cache. Not while hidden, or on a constrained network.
   */
  private warmOthers(): void {
    const build = this.build, view = this.view, drawn = this.drawn, key = `${build?.manifest.buildId}|${view?.key}`;
    if (this.disposed || this.held || !this.visible || !build || !view || !drawn || drawn.coarse || key === this.othersWarmed || constrainedNetwork()) return;
    const layers = (this.options.otherLayers?.() ?? []).filter(layer => !this.unavailable(build, layer));
    if (!layers.length || !this.canWarmFields(2 * layers.length * drawn.mosaic.bytes)) return;
    this.othersWarmed = key;
    this.cancel('warm');
    const controller = this.warmLoad = new AbortController(), frame = drawn.selection.frame;
    void Promise.allSettled(layers.flatMap(layer => [1, PREVIEW_COARSENING].map(coarsen => this.kindFor(layer)!.source.warm({
      build, layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, coarsen, priority: 'background', signal: controller.signal
    })))).then(() => { if (this.warmLoad === controller) this.warmLoad = null; });
  }

  /**
   * The drawn layer's own opacity, so a Lift scene left on screen while Climb loads keeps Lift's
   * opacity; without the pilot's choices (direct `setOpacity`) every layer takes the one value.
   */
  private opacityOf(layer: LayerId): number {
    return this.choices ? layerOpacity({ theme: this.opacityTheme, customLayer: isLiftLayer(layer) ? null : layer, opacityChoices: this.choices, satelliteActive: this.satelliteActive }) : this.opacity;
  }

  private render(): boolean {
    const shown = this.shown, layer = shown?.selection.layer, kind = layer && this.kindFor(layer);
    if (!shown || !layer || !kind) return this.host.show(null);
    // A shader failure leaves the same CPU host in charge of both flat and raised views.
    if (this.host === this.flatHost || (!this.flatHost && !this.map.getTerrain())) this.announce(shown);
    const ramp = kind.ramp(layer, this.theme), grid = kind.grid(shown.selection.build);
    if (ramp !== this.ramp) { this.ramp = ramp; this.rampSerial++; }
    const version = this.hostVersion;
    return this.host.show({
      mosaic: shown.mosaic, mosaicSerial: shown.serial, picture: kind.picture(shown.mosaic, layer, grid, this.theme, this.ascentOnly), ramp, rampSerial: this.rampSerial,
      opacity: this.visible ? this.opacityOf(layer) : 0, grid,
      // The same deck can be back on screen after a rapid round trip.
      onDrawn: serial => queueMicrotask(() => { if (version === this.hostVersion) this.drew(serial); }),
      onFailed: () => queueMicrotask(() => { if (version === this.hostVersion) this.hostFailure(); })
    });
  }

  /**
   * Stops drawing a scene kept from another group, once the new group has nothing to replace it.
   * A picture of the current group already on screen stays.
   */
  private dropOtherGroup(): void {
    const keep = this.drawn && this.drawn.group === this.family?.group ? this.drawn : null;
    const dropped = new Set([this.shown?.mosaic, this.drawn?.mosaic]);
    dropped.delete(keep?.mosaic);
    this.shown = this.drawn = keep; this.displayed = keep?.selection ?? null;
    this.render();
    for (const mosaic of dropped) if (mosaic && !this.referenced(mosaic)) { this.stale = this.stale.filter(item => item !== mosaic); mosaic.release(); }
    this.releaseStale();
  }

  private inUse(mosaic: MosaicBox): boolean {
    return this.shown?.mosaic === mosaic || this.drawn?.mosaic === mosaic;
  }

  private referenced(mosaic: MosaicBox): boolean {
    if (this.inUse(mosaic)) return true;
    for (const item of this.retained.values()) if (item === mosaic) return true;
    for (const item of this.previews.values()) if (item === mosaic) return true;
    return this.parkedMosaics().includes(mosaic);
  }

  /** Releases stale mosaics nothing draws or holds any more. */
  private releaseStale(): void {
    this.stale = this.stale.filter(mosaic => {
      if (this.inUse(mosaic)) return true;
      if (!this.referenced(mosaic)) mosaic.release();
      return false;
    });
  }

  /** Keeps `mosaic` for `frame` in the current view, evicting the least recently added beyond the cap. */
  private retain(frame: string, mosaic: MosaicBox, key = this.view?.key): void {
    if (key !== this.view?.key) { this.stale.push(mosaic); return; }
    const previous = this.retained.get(frame);
    this.retained.delete(frame);
    this.retained.set(frame, mosaic);
    if (previous && previous !== mosaic && !this.referenced(previous)) previous.release();
    // Evict frames outside the front of the intent first, then the oldest.
    const cap = LIFT_RETAINED_MOSAICS, wanted = new Set(this.intent.slice(0, cap - 1));
    const evictable = (old: string, item: MosaicBox) => old !== frame && old !== this.requested?.frame && !this.inUse(item);
    while (this.retained.size > cap) {
      const entries = [...this.retained].filter(([old, item]) => evictable(old, item));
      const victim = entries.find(([old]) => !wanted.has(old)) ?? entries[0];
      if (!victim) break;
      this.retained.delete(victim[0]);
      if (!this.referenced(victim[1])) victim[1].release();
    }
    this.options.onPreviewsChanged?.();
  }

  /** Loads the first horizon frames as mosaics and warms the rest, in intent order, `WARM_CONCURRENCY` at a time, while memory allows. */
  private warmHorizon(): void {
    const build = this.build, view = this.view, requested = this.requested, family = this.family;
    this.cancel('horizon');
    // The selected hour loads first; its detail draw, or its failure over a detail picture, starts the walk.
    if (this.disposed || this.held || !this.visible || this.selectedLoad || this.drawn?.coarse || !build || !view || !requested || !family) return;
    const frames = this.intent.slice(0, this.near).filter(frame => frame !== requested.frame && mapFrames(build).includes(frame));
    this.horizonLimited = false;
    const controller = this.horizonLoad = new AbortController(), signal = controller.signal;
    const estimate = this.drawn?.mosaic.bytes || 1;
    const request = (frame: string) => ({ build, layer: family.layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, priority: 'background' as const, signal });
    const live = () => !signal.aborted && !this.disposed && this.build === build && this.family === family && this.view === view;
    let mosaics = HORIZON_MOSAICS - frames.filter(frame => this.retained.has(frame)).length, running = 0;
    const queue = frames.filter(frame => !this.retained.has(frame)).map(frame => ({ frame, mosaic: mosaics-- > 0 })).filter(task => task.mosaic || !this.warmed.has(task.frame));
    const walk = async (): Promise<void> => {
      for (let task = queue.shift(); task && live() && !this.horizonLimited; task = queue.shift()) {
        if (!this.hasRoom(estimate * (running + 1))) { this.horizonLimited = true; this.emit(); return; }
        running++;
        try {
          if (task.mosaic) {
            const result = await family.kind.source.load(request(task.frame));
            if (result === 'unavailable') this.failed.add(task.frame);
            else if (!live()) result.release();
            else { this.retain(task.frame, result); this.emit(); }
          } else {
            await family.kind.source.warm(request(task.frame));
            if (live()) { this.warmed.add(task.frame); this.emit(); }
          }
        } catch (error) {
          // One hour's failure leaves the others loading; memory pressure ends the walk.
          if ((error instanceof WindCapacityError || error instanceof ForecastCapacityError) && live()) { this.horizonLimited = true; this.emit(); }
        } finally { running--; }
      }
    };
    const launch = () => {
      if (this.horizonLoad !== controller) return;
      void Promise.allSettled(Array.from({ length: WARM_CONCURRENCY }, walk)).then(() => {
        if (this.horizonLoad === controller) this.horizonLoad = null;
        // A near frame that failed at full detail still gets its coarse picture.
        if (live() && this.chaining) this.loadPreviews();
      });
    };
    // Every other frame gets the coarse level beside the walk, so each hour has a picture early; not on a constrained network.
    if (this.intent.length && !constrainedNetwork()) { this.chaining = true; this.loadPreviews(); }
    if (!this.seriesSource()) { launch(); return; }
    void this.fillSeries(frames, 1, signal).then(launch);
  }

  /** The mosaic source when it can take a series fill. The selected hour never calls this. */
  private seriesSource(): SeriesWarmTarget | null {
    const source = this.family?.kind.source;
    // The kind type names load and warm. The series methods are on the same mosaic object.
    return source && 'seriesTasks' in source ? source as unknown as SeriesWarmTarget : null;
  }

  /** Loads the series warmer on its own and fills chunk cache for `frames`. Failures leave the frame path. */
  private fillSeries(frames: readonly string[], coarsen: number, signal: AbortSignal, onProgress?: (frames: readonly string[]) => void): Promise<void> {
    const build = this.build, view = this.view, source = this.seriesSource();
    if (!build || !view || !source || frames.length === 0 || constrainedNetwork()) return Promise.resolve();
    return import('@av/client/series').then(({ warmSeriesWindow }) => warmSeriesWindow({
      source, build, frames, bounds: view.bounds, metresPerPixel: view.metresPerPixel, coarsen, signal, onProgress, layer: this.family?.layer
    })).catch(() => undefined);
  }

  /** True when another coarse preview can be stored (below cap, or enough out-of-intent previews can be evicted). */
  private canAdmitPreview(pending = 0): boolean {
    if (this.previews.size + pending < PREVIEW_MOSAICS) return true;
    const wanted = new Set(this.intent);
    let evictable = 0;
    for (const [old, item] of this.previews) {
      if (old !== this.requested?.frame && !this.inUse(item) && !wanted.has(old)) evictable++;
    }
    return this.previews.size - evictable + pending < PREVIEW_MOSAICS;
  }

  /** Keeps a coarse preview for `frame`, evicting the oldest out-of-intent preview when full. */
  private retainPreview(frame: string, mosaic: MosaicBox): void {
    const previous = this.previews.get(frame);
    this.previews.delete(frame);
    this.previews.set(frame, mosaic);
    if (previous && previous !== mosaic && !this.referenced(previous)) previous.release();
    const wanted = new Set(this.intent);
    while (this.previews.size > PREVIEW_MOSAICS) {
      const entries = [...this.previews].filter(([old, item]) => old !== frame && old !== this.requested?.frame && !this.inUse(item));
      const victim = entries.find(([old]) => !wanted.has(old)) ?? entries[0];
      if (!victim) break;
      this.previews.delete(victim[0]);
      if (!this.referenced(victim[1])) victim[1].release();
    }
  }

  /** Loads coarse mosaics of the current view, first in intent order, up to `WARM_CONCURRENCY` at a time. */
  private loadPreviews(): void {
    const build = this.build, view = this.view, family = this.family;
    if (this.disposed || this.held || !this.visible || !build || !view || !family) return;
    if (this.seriesSource()) {
      if (!this.previewSeries) {
        const targets = this.previewFrames();
        if (!targets.length) { this.enqueuePreviews(); return; }
        const abort = this.previewSeriesAbort = new AbortController();
        const ready = this.previewSeriesReady = new Set<string>();
        this.previewSeriesFrames = new Set(targets);
        const pending = this.previewSeries = this.fillSeries(targets, PREVIEW_COARSENING, abort.signal, frames => {
          if (!abort.signal.aborted && this.previewSeries === pending) {
            for (const frame of frames) ready.add(frame);
            this.enqueuePreviews();
          }
        }).then(() => {
          if (!abort.signal.aborted && this.previewSeries === pending) {
            this.previewSeries = null;
            this.previewSeriesAbort = null;
            this.previewSeriesFrames = null;
            this.previewSeriesReady = null;
            this.enqueuePreviews();
          }
        });
        return;
      }
    }
    this.enqueuePreviews();
  }

  /** Frames the coarse fill still has to draw, in intent order (distant intent frames before near ones). */
  private previewFrames(): string[] {
    const build = this.build;
    if (!build) return [];
    const known = new Set(mapFrames(build));
    return [...this.intent.slice(this.near), ...this.intent.slice(0, this.near)].filter((frame, index, all) => known.has(frame) && all.indexOf(frame) === index && !this.mosaicFor(frame) && !this.previews.has(frame) && !this.failed.has(frame) && !this.previewLoads.has(frame));
  }

  private enqueuePreviews(): void {
    const build = this.build, view = this.view, family = this.family;
    if (this.disposed || this.held || !this.visible || !build || !view || !family) return;
    const frames = this.previewFrames().filter(frame => !this.previewSeriesReady || this.previewSeriesReady.has(frame));
    // A loaded preview of this view is the best size estimate; else a preview level holds about a sixteenth of the detail cells.
    const sample = this.previews.values().next().value ?? (this.drawn?.coarse ? this.drawn.mosaic : undefined);
    const estimate = Math.max(1, Math.ceil(sample ? sample.bytes : (this.drawn?.mosaic.bytes ?? 0) / PREVIEW_COARSENING ** 2));
    for (const frame of frames) {
      if (this.previewLoads.size >= WARM_CONCURRENCY) return;
      if (!this.canAdmitPreview(this.previewLoads.size) || !this.hasRoom(estimate * (this.previewLoads.size + 1))) break;
      const controller = new AbortController();
      this.previewLoads.set(frame, controller);
      const settle = () => { if (this.previewLoads.get(frame) === controller) this.previewLoads.delete(frame); };
      void family.kind.source.load({ build, layer: family.layer, frame, bounds: view.bounds, metresPerPixel: view.metresPerPixel, coarsen: PREVIEW_COARSENING, priority: 'background', signal: controller.signal }).then(result => {
        settle();
        if (controller.signal.aborted || this.disposed || this.build !== build || this.family !== family || this.view !== view) { if (result !== 'unavailable') result.release(); return; }
        if (result === 'unavailable') this.failed.add(frame);
        else {
          this.retainPreview(frame, result);
          // The hour was selected while its coarse picture was loading here: it stands in until detail lands.
          if (this.selectedLoad && this.requested?.build === build && this.requested.frame === frame && !this.drawnFrame(build, frame)) this.reveal(this.requested, result, true);
        }
        this.options.onPreviewsChanged?.(); this.emit();
        this.continueChain();
      }, (error: unknown) => {
        settle();
        if (controller.signal.aborted) return;
        // Memory pressure ends the fill; the frame loads when it is selected.
        if (error instanceof WindCapacityError || error instanceof ForecastCapacityError) { this.chaining = false; return; }
        this.failed.add(frame); this.options.onPreviewsChanged?.(); this.continueChain();
      });
    }
    if (!this.previewLoads.size && !this.previewSeriesReady) this.chaining = false;
  }

  private continueChain(): void {
    if (this.chaining && !constrainedNetwork()) this.loadPreviews();
  }

  private cancel(kind: 'selected' | 'horizon' | 'prepare' | 'preview' | 'warm' | 'field'): void {
    if (kind === 'field') { this.fieldLoad?.controller.abort(); this.fieldLoad = null; return; }
    if (kind === 'preview') {
      const loads = [...this.previewLoads.values()];
      this.previewLoads.clear();
      this.previewSeriesAbort?.abort();
      this.previewSeriesAbort = null;
      this.previewSeries = null;
      this.previewSeriesFrames = null;
      this.previewSeriesReady = null;
      for (const load of loads) load.abort();
      return;
    }
    const field = `${kind}Load` as const;
    const controller = this[field];
    this[field] = null;
    controller?.abort();
  }

  private emit(): void {
    if (this.disposed) return;
    const build = this.build, frames = build ? mapFrames(build) : [];
    const ready = frames.filter(frame => !!this.mosaicFor(frame));
    const previewed = frames.filter(frame => !!this.mosaicFor(frame) || this.previews.has(frame));
    const prepared = frames.filter(frame => !!this.mosaicFor(frame) || this.previews.has(frame) || this.warmed.has(frame));
    const next: OverlayState = {
      displayed: this.displayed, requested: this.requested,
      // The view's own level is its full detail; a preview mosaic standing in for it is `overview`.
      quality: this.drawn ? this.drawn.coarse ? 'overview' : 'detail' : null,
      viewLoading: !!this.selectedLoad,
      overviewReady: prepared.length, overviewTotal: frames.length, overviewFailed: this.failed.size,
      incomplete: false, replacementFailed: this.replacementFailed, limited: this.selectedLimited || this.horizonLimited,
      previewReadyFrames: previewed, detailReadyFrames: ready
    };
    // A coarse stand-in still waits for its detail.
    const pending = !!this.requested && !this.replacementFailed && (!matches(this.displayed, this.requested) || !!this.selectedLoad && !!this.drawn?.coarse);
    if (pending !== this.selectedPending || (pending && !matches(this.pendingSelection, this.requested))) {
      this.selectedPending = pending; this.pendingSelection = pending ? this.requested : null;
      this.options.onSelectedPending?.(pending, this.requested);
    }
    if (sameOverlayState(this.lastState, next)) return;
    this.lastState = next; this.onState(next);
  }
}
