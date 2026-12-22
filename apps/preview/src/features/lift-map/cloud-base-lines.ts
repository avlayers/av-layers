import type { FieldMosaic, MosaicBox, PinnedBuild } from '@av/client';
import { STATUS_MASK, STATUS_VALID, type LayerId } from '@av/contracts/layers';
import type { ChannelView, MapChannel } from '../../channels/channel';
import type { Grid } from '@av/contracts/geometry';
import type { Map } from 'maplibre-gl';
import { solarPosition } from '@av/solar';
import { cloudPlanesOf, releaseCloudScratch, type CloudPlanes } from './cloud-base-prep';
import { mosaicCrop } from './lift-map-overlay';

/** The Field's picture on screen (`LiftRouter.scene()`). */
type Scene = { readonly mosaic: MosaicBox; readonly layer: LayerId; readonly build: PinnedBuild; readonly frame: string; readonly coarse: boolean; readonly grid: Grid } | null;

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
 * Cloud base status note when nothing draws in view (`onNote`, empty otherwise), plus scratch buffer release when
 * Cloud base is not the active Field. `follow` runs on each new picture and `moveend` re-reads the note.
 */
export class CloudBaseLinesChannel implements MapChannel {
  private note = '';
  private disposed = false;

  constructor(private readonly map: Map, private readonly scene: () => Scene, private view: ChannelView, private readonly onNote: (note: string) => void) {
    map.on('moveend', this.follow);
  }

  readonly follow = (): void => {
    const { liftVisible, peeking, customLayer } = this.view;
    const scene = !this.disposed && liftVisible && !peeking && customLayer === 'surface-lcl-msl' ? this.scene() : null;
    const planes = scene?.layer === 'surface-lcl-msl' ? cloudPlanesOf(scene.mosaic as FieldMosaic) : null;
    if (customLayer !== 'surface-lcl-msl') releaseCloudScratch();
    this.setNote(planes && scene ? cloudNote(planes, (scene.mosaic as FieldMosaic).flags, this.viewTexels(scene), this.map.getCenter(), this.validMs(scene)) : '');
  };

  update(view: ChannelView): void { this.view = view; this.follow(); }
  clear(): void { this.setNote(''); }
  destroy(): void {
    this.disposed = true;
    this.map.off('moveend', this.follow);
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
