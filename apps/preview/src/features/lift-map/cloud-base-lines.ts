import { baseUnits, type WindSpeedSystem } from '@av/contracts/units';
import type { FieldMosaic, MosaicBox, PinnedBuild, UnitSystem } from '@av/client';
import { STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import type { ChannelView, MapChannel } from '../../channels/channel';
import type { Grid, GridGeometry } from '@av/contracts/geometry';
import type { Map } from 'maplibre-gl';
import { solarPosition } from '@av/solar';
import { contourLines } from '../sky/contours';
import { weatherContourBeforeId } from '../sky/sky-layer-order';
import { lonNear } from '../map/mercator';
import { cloudPlanesOf, releaseCloudScratch, type CloudPlanes } from './cloud-base-prep';
import { mosaicCrop } from './lift-map-overlay';

type Line = { type: 'Feature'; properties: { label: string }; geometry: { type: 'LineString'; coordinates: [number, number][] } };
interface LineCollection { type: 'FeatureCollection'; features: Line[] }

const SOURCE = 'av-cloud-base-lines', HALO = 'av-cloud-base-halo', LINE = 'av-cloud-base-line', LABEL = 'av-cloud-base-label', PILL = 'av-cloud-base-pill';
const EMPTY: LineCollection = { type: 'FeatureCollection', features: [] };
const FOOT = 0.3048;
/** Line levels in metres: every 500 m, or every 1,500 ft, labelled in the display unit. */
const LEVELS: Readonly<Record<WindSpeedSystem, readonly { metres: number; label: string }[]>> = {
  metric: Array.from({ length: 16 }, (_, i) => ({ metres: 500 * (i + 1), label: String(500 * (i + 1)) })),
  imperial: Array.from({ length: 17 }, (_, i) => ({ metres: 1500 * (i + 1) * FOOT, label: String(1500 * (i + 1)) }))
};

/** A traced line spans at least this many texels: shorter rings and stubs on a speckled cumulus edge are noise. */
const LINE_MIN_TEXELS = 3;

/**
 * The Cloud base lines on `mosaic`'s planes: the drawn base (`CloudPlanes.bases`) traced at each level within its range,
 * through texels the map draws as cumulus, so each line lies on the band edge it labels, then mapped to lon/lat.
 */
export function cloudBaseLines(planes: CloudPlanes, mosaic: Pick<MosaicBox, 'stride' | 'originX' | 'originY'>, geometry: GridGeometry, units: UnitSystem): LineCollection {
  const { width, height, tiers, bases } = planes, { stride, originX, originY } = mosaic, size = width * height;
  const base = new Uint16Array(size), drawn = new Uint8Array(size);
  let low = Infinity, high = -Infinity;
  for (let i = 0; i < size; i++) {
    base[i] = bases[i * 2]!;
    if (tiers[i * 4]! < 128) continue;
    drawn[i] = 1; low = Math.min(low, base[i]!); high = Math.max(high, base[i]!);
  }
  const toGeo = (tx: number, ty: number): [number, number] => {
    const point = geometry.gridToGeographic((originX + tx) * stride + (stride - 1) / 2, (originY + ty) * stride + (stride - 1) / 2);
    return point ? [point.lon, point.lat] : [Number.NaN, Number.NaN];
  };
  const features: Line[] = [];
  for (const { metres, label } of LEVELS[baseUnits(units)]) {
    if (metres <= low || metres > high) continue;
    for (const line of contourLines(base, width, height, metres, (x, y) => [x, y], { valid: drawn })) {
      let x0 = Infinity, x1 = -Infinity, y0 = Infinity, y1 = -Infinity;
      for (const [x, y] of line) { x0 = Math.min(x0, x); x1 = Math.max(x1, x); y0 = Math.min(y0, y); y1 = Math.max(y1, y); }
      if (Math.hypot(x1 - x0, y1 - y0) < LINE_MIN_TEXELS) continue;
      let part: [number, number][] = [];
      // Split at unmappable points, keeping longitudes continuous as the lift mesh does.
      for (const [x, y] of [...line, [Number.NaN, Number.NaN] as [number, number]]) {
        const point = Number.isFinite(x) ? toGeo(x, y) : [Number.NaN, Number.NaN] as [number, number];
        if (Number.isFinite(point[0]) && Number.isFinite(point[1])) { if (part.length) point[0] = lonNear(point[0], part.at(-1)![0]); part.push(point); continue; }
        if (part.length > 1) features.push({ type: 'Feature', properties: { label }, geometry: { type: 'LineString', coordinates: part } });
        part = [];
      }
    }
  }
  return { type: 'FeatureCollection', features };
}

/** A white-edged dark pill at twice CSS pixels, stretched around each label. */
function pill(): { width: number; height: number; data: Uint8Array } {
  const width = 40, height = 36, radius = 16, data = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const dx = Math.max(radius - x - 0.5, x + 0.5 - (width - radius), 0), dy = Math.max(radius - y - 0.5, y + 0.5 - (height - radius), 0), d = Math.hypot(dx, dy);
    const inside = Math.max(0, Math.min(1, radius - d));
    if (inside) data.set(d > radius - 2.5 ? [255, 255, 255, Math.round(230 * inside)] : [33, 38, 95, 235], (y * width + x) * 4);
  }
  return { width, height, data };
}

/** Draws Cloud base lines and their labels as MapLibre vectors under place labels, re-adding them after a style change. */
class CloudBaseLineLayer {
  private data = EMPTY;
  private shown: { planes: CloudPlanes; units: UnitSystem } | null = null;

  constructor(private readonly map: Map) { map.on('style.load', this.install); }

  /** Lines through `scene`'s planes in `units`, or none. */
  show(scene: { planes: CloudPlanes; mosaic: Pick<MosaicBox, 'stride' | 'originX' | 'originY'>; geometry: GridGeometry; units: UnitSystem } | null): void {
    if (scene?.planes === this.shown?.planes && scene?.units === this.shown?.units) return;
    this.shown = scene && { planes: scene.planes, units: scene.units };
    this.data = scene ? cloudBaseLines(scene.planes, scene.mosaic, scene.geometry, scene.units) : EMPTY;
    this.install();
  }

  destroy(): void {
    this.map.off('style.load', this.install);
    try { for (const id of [LABEL, LINE, HALO]) if (this.map.getLayer(id)) this.map.removeLayer(id); if (this.map.getSource(SOURCE)) this.map.removeSource(SOURCE); if (this.map.hasImage(PILL)) this.map.removeImage(PILL); } catch { /* map already removed */ }
  }

  private readonly install = (): void => {
    const source = this.map.getSource(SOURCE) as { setData(data: unknown): void } | undefined;
    if (source) { source.setData(this.data); return; }
    if (!this.data.features.length) return;
    const before = weatherContourBeforeId(this.map), layout = { 'line-cap': 'round', 'line-join': 'round' } as const;
    if (!this.map.hasImage(PILL)) this.map.addImage(PILL, pill(), { pixelRatio: 2, stretchX: [[16, 24]], stretchY: [[16, 20]], content: [10, 4, 30, 32] });
    this.map.addSource(SOURCE, { type: 'geojson', data: this.data });
    this.map.addLayer({ id: HALO, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#ffffff', 'line-opacity': 0.78, 'line-width': 3 } }, before);
    this.map.addLayer({ id: LINE, type: 'line', source: SOURCE, layout, paint: { 'line-color': '#142846', 'line-opacity': 0.85, 'line-width': 1.2 } }, before);
    this.map.addLayer({
      id: LABEL, type: 'symbol', source: SOURCE,
      layout: { 'symbol-placement': 'line', 'symbol-spacing': 320, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': 11, 'text-rotation-alignment': 'viewport', 'text-keep-upright': true, 'icon-image': PILL, 'icon-text-fit': 'both', 'icon-rotation-alignment': 'viewport', 'text-padding': 24 },
      paint: { 'text-color': '#ffffff' }
    }, before);
  };
}

/** The Field's picture on screen (`LiftRouter.scene()`). */
type Scene = { readonly mosaic: MosaicBox; readonly layer: LayerId; readonly build: PinnedBuild; readonly frame: string; readonly coarse: boolean; readonly grid: Grid; readonly geometry: GridGeometry } | null;
/** A new picture this soon after the last is a scrub: tracing waits until the hour holds this long. */
const SETTLE_MS = 150;

/**
 * The key's note over a Cloud base picture that draws nothing between texel corners `x0, y0` and `x1, y1`: night at the
 * map centre, else no cumulus in view; empty where anything above blue draws, and where no texel in view has data (`flags`),
 * since that says nothing about cloud. @internal
 */
export function cloudNote(planes: CloudPlanes, flags: Uint8Array, [x0, y0, x1, y1]: readonly [number, number, number, number], centre: { lat: number; lng: number }, validMs: number | null): string {
  let known = false;
  for (let y = Math.max(0, Math.floor(y0)); y < Math.min(planes.height, Math.ceil(y1)); y++)
    for (let x = Math.max(0, Math.floor(x0)); x < Math.min(planes.width, Math.ceil(x1)); x++) {
      const i = y * planes.width + x;
      if (planes.tiers[i * 4 + 1]! >= 128) return '';
      known ||= (flags[i]! & STATUS_MASK) === STATUS_VALID;
    }
  if (!known) return '';
  return validMs !== null && solarPosition(centre.lat, centre.lng, validMs).elevationDeg <= 0 ? 'Night: no thermals' : 'No cumulus in view';
}

/**
 * Cloud base lines over the Cloud base Field's picture on screen, while it shows, and the key's note when nothing draws
 * in view (`onNote`, empty otherwise). `follow` runs on each new picture; lines wait for a scrub to settle, and a move
 * re-reads the note.
 */
export class CloudBaseLinesChannel implements MapChannel {
  private readonly lines: CloudBaseLineLayer;
  private note = '';
  private disposed = false;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private lastPicture = Number.NEGATIVE_INFINITY;
  /** When the picture on screen may trace its lines: at once, or once a scrub has held it `SETTLE_MS`. */
  private settleAt = 0;
  private planes: CloudPlanes | null = null;
  /** The planes whose lines are on screen. */
  private traced: CloudPlanes | null = null;

  constructor(private readonly map: Map, private readonly scene: () => Scene, private view: ChannelView, private readonly onNote: (note: string) => void) {
    this.lines = new CloudBaseLineLayer(map);
    map.on('moveend', this.follow);
  }

  readonly follow = (): void => {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    const { liftVisible, peeking, units, customLayer } = this.view, scene = !this.disposed && liftVisible && !peeking && customLayer === 'surface-lcl-msl' ? this.scene() : null;
    const planes = scene?.layer === 'surface-lcl-msl' ? cloudPlanesOf(scene.mosaic as FieldMosaic) : null;
    if (customLayer !== 'surface-lcl-msl') releaseCloudScratch();
    this.setNote(planes && scene ? cloudNote(planes, (scene.mosaic as FieldMosaic).flags, this.viewTexels(scene), this.map.getCenter(), this.validMs(scene)) : '');
    // A coarse stand-in gets no lines: its detail follows.
    if (!planes || !scene || scene.coarse) {
      if (scene?.coarse && planes !== this.planes) this.lastPicture = Date.now();
      this.planes = scene?.coarse ? planes : null; this.traced = null; this.lines.show(null); return;
    }
    const now = Date.now();
    if (planes !== this.planes) {
      this.settleAt = now - this.lastPicture < SETTLE_MS ? now + SETTLE_MS : now;
      this.lastPicture = now; this.planes = planes;
    }
    if (now < this.settleAt) { this.traced = null; this.lines.show(null); this.timer = setTimeout(this.follow, this.settleAt - now); return; }
    this.lines.show({ planes, mosaic: scene.mosaic, geometry: scene.geometry, units });
    // A trace slower than the settle time must not make the next step of a scrub look like a pause.
    if (this.traced !== planes) { this.traced = planes; this.lastPicture = Date.now(); }
  };

  update(view: ChannelView): void { this.view = view; this.follow(); }
  clear(): void {
    if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; }
    this.planes = this.traced = null; this.lines.show(null); this.setNote('');
  }
  destroy(): void {
    this.disposed = true;
    if (this.timer !== null) clearTimeout(this.timer);
    this.map.off('moveend', this.follow);
    this.lines.destroy();
  }

  private setNote(note: string): void { if (note !== this.note) this.onNote(this.note = note); }

  private validMs(scene: NonNullable<Scene>): number | null {
    const valid = scene.build.manifest.frames.find(frame => frame.id === scene.frame)?.validTime;
    return valid ? Date.parse(valid) : null;
  }

  /** The view's bounds in the mosaic's texel coordinates (`mosaicCrop`), or the whole mosaic where the view leaves the grid. */
  private viewTexels({ mosaic, grid }: NonNullable<Scene>): [number, number, number, number] {
    const bounds = this.map.getBounds(), crop = mosaicCrop(mosaic, grid, [bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()]);
    if (!crop) return [0, 0, mosaic.width, mosaic.height];
    return [Math.min(crop.x, crop.x + crop.width), Math.min(crop.y, crop.y + crop.height), Math.max(crop.x, crop.x + crop.width), Math.max(crop.y, crop.y + crop.height)];
  }
}
