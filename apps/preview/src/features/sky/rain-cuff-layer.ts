import type { ImageSource, Map as MapLibreMap } from 'maplibre-gl';
import { clampOpacity, previewRasterLayer, type PreparationBudget } from '@av/client';
import { BudgetedBitmapCache } from './bitmap-cache';
import type { PrecipField } from './precip-field';
import { renderRainInnerVignetteRgba } from './rain-cuff';
import type { ChannelStyles } from '../../themes/theme';
import {
  RAIN_CUFF_LAYER_ID,
  rainCuffBeforeId,
  removeStyle
} from './sky-layer-order';

type Coordinates = [[number, number], [number, number], [number, number], [number, number]];
interface CachedRainCuff {
  readonly image: ImageData | null;
  readonly coordinates: Coordinates;
}

const RAIN_CUFF_SOURCE_ID = RAIN_CUFF_LAYER_ID;
const MAX_CUFF_CACHE = 48;

/** Owns the `av-rain-cuff` image source and raster layer: renders the inner vignette per field into cached pixels. */
export class RainCuffLayer {
  private readonly cache: BudgetedBitmapCache<CachedRainCuff>;
  private shownKey = '';
  private dryHidden = false;
  private lastStyleSig = '';
  /** Over a Field the fill draws lighter (`skyOverField`). */
  fill = 1;

  constructor(private readonly map: MapLibreMap, budget?: PreparationBudget) {
    this.cache = new BudgetedBitmapCache(MAX_CUFF_CACHE, 'sky-rain-cuff-bitmap', budget);
  }

  paint(field: PrecipField, styles: ChannelStyles, opacity: number, visible: boolean): void {
    const cuffKey = `${field.key}:${styles.darkChrome ? 1 : 0}:${styles.rainEdge.cuffRgb.join(',')}:${styles.rainEdge.cuffMaxAlpha}`;
    // MapLibre uploads the pixels and keeps its own reference, so an evicted entry only releases its budget lease.
    let entry = this.cache.get(cuffKey);
    if (!entry) {
      const image = new ImageData(field.cols, field.rows);
      entry = {
        image: renderRainInnerVignetteRgba(field, styles, image.data) ? image : null,
        coordinates: [[field.west, field.north], [field.east, field.north], [field.east, field.south], [field.west, field.south]]
      };
      this.cache.set(cuffKey, entry, this.shownKey);
    }

    if (!entry.image) {
      // Keep any mounted cuff source intact at opacity 0 instead of removing/re-adding layers on dry<->wet scrubs.
      if (!this.dryHidden) {
        this.dryHidden = true;
        this.lastStyleSig = '';
      }
      if (this.map.getLayer(RAIN_CUFF_SOURCE_ID)) {
        this.map.setPaintProperty(RAIN_CUFF_SOURCE_ID, 'raster-opacity', 0);
      }
      return;
    }

    if (this.dryHidden) {
      this.dryHidden = false;
      this.lastStyleSig = '';
    }

    if (!this.map.getSource(RAIN_CUFF_SOURCE_ID)) {
      this.shownKey = '';
      this.lastStyleSig = '';
      this.map.addSource(RAIN_CUFF_SOURCE_ID, { type: 'image', coordinates: entry.coordinates });
      const layer = previewRasterLayer(visible ? clampOpacity((0.66 + opacity * 0.34) * this.fill) : 0);
      this.map.addLayer(
        { ...layer, id: RAIN_CUFF_SOURCE_ID, source: RAIN_CUFF_SOURCE_ID, paint: { ...layer.paint, 'raster-opacity-transition': { duration: 0, delay: 0 } } },
        rainCuffBeforeId(this.map)
      );
    }

    if (this.shownKey !== cuffKey) {
      this.map.getSource<ImageSource>(RAIN_CUFF_SOURCE_ID)?.updateImage({ image: entry.image, coordinates: entry.coordinates });
      this.shownKey = cuffKey;
    }
  }

  syncStyle(opacity: number, visible: boolean): void {
    const hasLayer = Boolean(this.map.getLayer(RAIN_CUFF_SOURCE_ID));
    const cuffOpacity = visible && !this.dryHidden ? clampOpacity((0.66 + opacity * 0.34) * this.fill) : 0;
    const sig = `${hasLayer}:${visible}:${cuffOpacity.toFixed(3)}`;
    if (sig === this.lastStyleSig) return;
    this.lastStyleSig = sig;
    if (hasLayer) this.map.setPaintProperty(RAIN_CUFF_SOURCE_ID, 'raster-opacity', cuffOpacity);
  }

  /** Evicts offscreen cached rain cuff bitmaps to free at least `requiredBytes`, keeping the shown bitmap. */
  relievePressure(requiredBytes = 1): number {
    return this.cache.relievePressure(requiredBytes, this.shownKey);
  }

  /** Removes the layer and source, and drops the cache. */
  clear(): void {
    this.shownKey = '';
    this.dryHidden = false;
    this.lastStyleSig = '';
    removeStyle(this.map, [RAIN_CUFF_SOURCE_ID], [RAIN_CUFF_SOURCE_ID]);
    this.cache.clear();
  }
}
