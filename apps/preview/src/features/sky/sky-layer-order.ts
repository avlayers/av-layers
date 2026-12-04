import type { Map as MapLibreMap } from 'maplibre-gl';
import { seamInsertBefore, WEATHER_CEILING_ID, windInsertBefore } from '@av/client';

export const RAIN_CUFF_LAYER_ID = 'av-rain-cuff';
const FIRST_VECTOR_LINE_ID = 'waterway';
const FIRST_VECTOR_SYMBOL_ID = 'aero-strip';
const FALLBACK_SYMBOL_ID = 'place-village';
const FIRST_PEAK_LABEL_ID = 'peak-minor';

interface ImageSourceInternal {
  readonly image?: unknown;
  readonly _imageDirty?: boolean;
}

/** Removes `layers`, then `sources`, where the style has them. */
export function removeStyle(map: MapLibreMap, layers: readonly string[], sources: readonly string[]): void {
  for (const id of layers) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of sources) if (map.getSource(id)) map.removeSource(id);
}

/** Inserts vector weather lines above roads, borders, and weather rasters, and below airport, peak, and place labels. */
export function weatherContourBeforeId(map: MapLibreMap): string | undefined {
  if (typeof map.getLayer === 'function') {
    if (map.getLayer(FIRST_VECTOR_SYMBOL_ID)) return FIRST_VECTOR_SYMBOL_ID;
    if (map.getLayer(FALLBACK_SYMBOL_ID)) return FALLBACK_SYMBOL_ID;
  }
  return windInsertBefore(map);
}

/** Inserts the raster storm cuff (`av-rain-cuff`) above thermal lift and cloud decks, and below vector waterways, roads, borders, and labels. */
export function rainCuffBeforeId(map: MapLibreMap): string | undefined {
  if (typeof map.getLayer === 'function' && map.getLayer(FIRST_VECTOR_LINE_ID)) {
    return FIRST_VECTOR_LINE_ID;
  }
  return weatherContourBeforeId(map);
}

/** Inserts flying-site dots and names above weather contours and airfield labels, and below peak and place labels. */
export function sitesBeforeId(map: MapLibreMap): string | undefined {
  if (typeof map.getLayer === 'function' && map.getLayer(FIRST_PEAK_LABEL_ID)) return FIRST_PEAK_LABEL_ID;
  return weatherContourBeforeId(map);
}

/** Inserts raster cloud cover (`av-sky-clouds`) after `av-hillshade-top` and before `av-rain-cuff`, vector lines, and labels. */
export function cloudRasterBeforeId(map: MapLibreMap): string | undefined {
  if (typeof map.getLayer === 'function') {
    if (map.getLayer(RAIN_CUFF_LAYER_ID)) return RAIN_CUFF_LAYER_ID;
    if (map.getLayer(FIRST_VECTOR_LINE_ID)) return FIRST_VECTOR_LINE_ID;
    const contourAnchor = weatherContourBeforeId(map);
    if (contourAnchor) return contourAnchor;
    if (map.getLayer(WEATHER_CEILING_ID)) return undefined;
  }
  return seamInsertBefore(map);
}

/** Inserts isobar line numbers and H/L pressure centers below wind streamlines and barbs. */
export function isobarLabelBeforeId(map: MapLibreMap): string | undefined {
  return windInsertBefore(map);
}

/** Returns true if MapLibre's `ImageSource` still holds an un-uploaded reference to `bitmap`. */
export function isBitmapPendingOnImageSource(map: MapLibreMap, sourceId: string, bitmap: ImageBitmap): boolean {
  if (typeof map.getSource !== 'function') return false;
  const src = map.getSource(sourceId) as ImageSourceInternal | undefined;
  if (!src) return false;
  return src.image === bitmap && src._imageDirty !== false;
}

/**
 * Retires `ImageBitmap` instances handed to `ImageSource.updateImage()` after MapLibre uploads
 * `this.image` on the next `Map._render()` frame.
 */
export class OwnedImageBitmapRetirer {
  private shown: ImageBitmap | null = null;
  private readonly retired: ImageBitmap[] = [];
  private renderHooked = false;

  present(map: MapLibreMap, sourceId: string, next: ImageBitmap): void {
    if (this.shown && this.shown !== next) {
      this.retired.push(this.shown);
    }
    this.shown = next;
    this.flushUploaded(map, sourceId);

    if (this.retired.length > 0 && !this.renderHooked && typeof (map as { once?: unknown }).once === 'function') {
      this.renderHooked = true;
      map.once('render', () => {
        this.renderHooked = false;
        this.flushUploaded(map, sourceId);
      });
    }
  }

  flushUploaded(map: MapLibreMap, sourceId: string): void {
    for (let i = this.retired.length - 1; i >= 0; i--) {
      const candidate = this.retired[i]!;
      if (candidate !== this.shown && !isBitmapPendingOnImageSource(map, sourceId, candidate)) {
        this.retired.splice(i, 1);
        candidate.close();
      }
    }
  }

  /** Call after `map.removeLayer` and `map.removeSource` have detached the WebGL source. */
  releaseAllAfterSourceRemoved(): void {
    if (this.shown) {
      this.shown.close();
      this.shown = null;
    }
    while (this.retired.length > 0) {
      this.retired.pop()?.close();
    }
  }
}
