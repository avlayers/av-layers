import type { Map as MapLibreMap } from 'maplibre-gl';
import { SEAM_HALO_ID, seamInsertBefore, WEATHER_CEILING_ID, windInsertBefore } from '@av/client';

export const RAIN_CUFF_LAYER_ID = 'av-rain-cuff';
/** Raster cloud cover (`cloud-layer.ts`); its source has the same id. */
export const CLOUD_RASTER_ID = 'av-sky-clouds';
const FIRST_VECTOR_LINE_ID = 'waterway';
const FIRST_VECTOR_SYMBOL_ID = 'aero-strip';
const FALLBACK_SYMBOL_ID = 'place-village';
const FIRST_PEAK_LABEL_ID = 'peak-minor';
/** The lowest airspace layer (`features/airspace/airspace-layer.ts`). */
export const AIRSPACE_BAND_ID = 'av-airspace-band';
/** The flying sites' lowest layer (`sites-layer.ts`). */
export const SITE_DOT_LAYER_ID = 'av-sites-dot';

/** Removes `layers`, then `sources`, where the style has them. */
export function removeStyle(map: MapLibreMap, layers: readonly string[], sources: readonly string[]): void {
  for (const id of layers) if (map.getLayer(id)) map.removeLayer(id);
  for (const id of sources) if (map.getSource(id)) map.removeSource(id);
}

/** Inserts airspace edges and line labels above roads, borders and weather lines, and below airport, peak, and place labels. */
export function airspaceBeforeId(map: MapLibreMap): string | undefined {
  if (map.getLayer(FIRST_VECTOR_SYMBOL_ID)) return FIRST_VECTOR_SYMBOL_ID;
  if (map.getLayer(FALLBACK_SYMBOL_ID)) return FALLBACK_SYMBOL_ID;
  return windInsertBefore(map);
}

/** Inserts airspace point labels above every basemap label, and below wind, the route, and the coverage seam. */
export function airspaceLabelBeforeId(map: Pick<MapLibreMap, 'getLayersOrder'>): string | undefined {
  return map.getLayersOrder().find(id => id.startsWith('av-route-') || id === SEAM_HALO_ID || id === 'deck-maplibre-layer-group-last' || id === `deck-maplibre-layer-group-before:${SEAM_HALO_ID}`);
}

/** Inserts vector weather lines above roads, borders, and weather rasters, and below airspace, airport, peak, and place labels. */
export function weatherContourBeforeId(map: MapLibreMap): string | undefined {
  return map.getLayer(AIRSPACE_BAND_ID) ? AIRSPACE_BAND_ID : airspaceBeforeId(map);
}

/** Inserts the raster storm cuff (`av-rain-cuff`) above thermal lift and cloud decks, and below vector waterways, roads, borders, and labels. */
export function rainCuffBeforeId(map: MapLibreMap): string | undefined {
  if (map.getLayer(FIRST_VECTOR_LINE_ID)) return FIRST_VECTOR_LINE_ID;
  return weatherContourBeforeId(map);
}

/** Inserts the Ridge Field (`av-ridge`) below cloud cover and the storm cuff, whichever mounted first. */
export function ridgeBeforeId(map: MapLibreMap): string | undefined {
  if (map.getLayer(CLOUD_RASTER_ID)) return CLOUD_RASTER_ID;
  if (map.getLayer(RAIN_CUFF_LAYER_ID)) return RAIN_CUFF_LAYER_ID;
  return rainCuffBeforeId(map);
}

/** Inserts flying-site dots and names above weather contours, airspace and airfield labels, and below peak and place labels. */
export function sitesBeforeId(map: MapLibreMap): string | undefined {
  if (map.getLayer(FIRST_PEAK_LABEL_ID)) return FIRST_PEAK_LABEL_ID;
  return airspaceBeforeId(map);
}

/** Inserts storm bolts above weather contours and airfield labels, and below flying sites (`av-sites-dot`), peak and place labels. */
export function stormBoltBeforeId(map: MapLibreMap): string | undefined {
  return map.getLayer(SITE_DOT_LAYER_ID) ? SITE_DOT_LAYER_ID : sitesBeforeId(map);
}

/** Inserts raster cloud cover (`av-sky-clouds`) after `av-hillshade-top` and before `av-rain-cuff`, vector lines, and labels. */
export function cloudRasterBeforeId(map: MapLibreMap): string | undefined {
  if (map.getLayer(RAIN_CUFF_LAYER_ID)) return RAIN_CUFF_LAYER_ID;
  if (map.getLayer(FIRST_VECTOR_LINE_ID)) return FIRST_VECTOR_LINE_ID;
  const contourAnchor = weatherContourBeforeId(map);
  if (contourAnchor) return contourAnchor;
  if (map.getLayer(WEATHER_CEILING_ID)) return undefined;
  return seamInsertBefore(map);
}

/** Inserts isobar line numbers and H/L pressure centers below wind streamlines and barbs. */
export function isobarLabelBeforeId(map: MapLibreMap): string | undefined {
  return windInsertBefore(map);
}
