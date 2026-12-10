import { previewRasterLayer, seamInsertBefore } from '@av/client';
import { prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { ImageSource, Map } from 'maplibre-gl';
import { invMercY, lonNear, MAX_LAT, mercY, metresPerPixel } from '../map/mercator';
import { onSettle } from '../map/settle';
import { colourTexel, type NumericPicture } from './lift-colour';
import type { LiftLayerHost } from './lift-map-overlay';
import type { LiftMapLayerProps } from './lift-map-layer';

/** Longest edge of the coloured image in pixels; MapLibre scales it to the view (`raster-resampling` linear). */
export const CPU_MAX_EDGE = 512;
/** Image pixels per mosaic texel at most: finer adds no data, only cost. */
const PIXELS_PER_TEXEL = 4;
/** The image covers this share of the view past each edge, so a short pan finds colour before the next settle. */
const CPU_PAD = 0.15;
/** Main-thread time one colouring step may take before it yields to input and rendering. */
const SLICE_MS = 8;
/** Rows coloured between clock checks. */
const SLICE_ROWS = 16;
/** Pixels between projected lattice nodes; texel coordinates between nodes are bilinear, like the GPU mesh's every 4 texels. */
const LATTICE = 8;
const ID = 'av-lift-cpu';

type Placement = NonNullable<LiftMapLayerProps['mosaic']>;
/** west, south, east, north; east > west, longitudes continuous. */
type Box = readonly [number, number, number, number];
type Props = Omit<LiftMapLayerProps, 'beforeId'>;
type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;

/**
 * Colours `picture` into `image`, whose pixels sit evenly in Web Mercator over `box`, as the numeric
 * map's shader would draw it there: each pixel centre goes lon/lat → grid (`geometry`, any projection)
 * → mosaic texel → `colourTexel`. Grid positions come from a lattice every `LATTICE` pixels; pixels
 * off the mosaic stay clear. Colours rows `from` … `to` − 1 only, so a caller can spread the work.
 */
export function colourView(picture: NumericPicture, ramp: Uint8Array, mosaic: Placement, grid: Grid, geometry: GridGeometry, box: Box, image: Pixels, from = 0, to = image.height): void {
  const { width, height, data } = image, [west, south, east, north] = box, top = mercY(north), span = top - mercY(south);
  const columns = Math.floor((width - 1) / LATTICE) + 2, rows = Math.floor((height - 1) / LATTICE) + 2;
  const { stride, originX, originY } = mosaic, levelWidth = stride === 1 ? grid.width : Math.ceil(grid.width / stride);
  const node = (value: number) => stride === 1 ? value : (value - (stride - 1) / 2) / stride;
  // Longitudes near the grid's own centre keep a regional grid continuous across the antimeridian.
  const centre = geometry.gridToGeographic((grid.width - 1) / 2, (grid.height - 1) / 2)?.lon ?? 0;
  const gridX = new Float64Array(columns * rows), tx = new Float64Array(columns * rows), ty = new Float64Array(columns * rows);
  for (let row = Math.floor(from / LATTICE), last = Math.min(rows - 1, Math.floor((to - 1) / LATTICE) + 1); row <= last; row++) {
    const lat = invMercY(top - (row * LATTICE + 0.5) / height * span);
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column, point = geometry.geographicToGrid(lat, lonNear(west + (column * LATTICE + 0.5) / width * (east - west), centre));
      if (!point) { gridX[index] = tx[index] = ty[index] = NaN; continue; }
      let x = point.x;
      // A wrapped grid's columns restart at its seam: keep them continuous along the lattice.
      const previous = column ? gridX[index - 1]! : row * LATTICE > from ? gridX[index - columns]! : NaN;
      if (grid.wrapLongitude && Number.isFinite(previous)) x += grid.width * Math.round((previous - x) / grid.width);
      gridX[index] = x;
      tx[index] = node(x) - originX + 0.5; ty[index] = node(point.y) - originY + 0.5;
    }
  }
  for (let row = from; row < to; row++) {
    const r = Math.floor(row / LATTICE), fy = (row - r * LATTICE) / LATTICE, a = r * columns, b = a + columns;
    for (let column = 0; column < width; column++) {
      const c = Math.floor(column / LATTICE), fx = (column - c * LATTICE) / LATTICE, offset = (row * width + column) * 4;
      const upperX = tx[a + c]! + (tx[a + c + 1]! - tx[a + c]!) * fx, lowerX = tx[b + c]! + (tx[b + c + 1]! - tx[b + c]!) * fx;
      const upperY = ty[a + c]! + (ty[a + c + 1]! - ty[a + c]!) * fx, lowerY = ty[b + c]! + (ty[b + c + 1]! - ty[b + c]!) * fx;
      let x = upperX + (lowerX - upperX) * fy;
      const y = upperY + (lowerY - upperY) * fy;
      if (grid.wrapLongitude && (x < 0 || x > mosaic.width)) x = ((x % levelWidth) + levelWidth) % levelWidth;
      if (x >= 0 && y >= 0 && x <= mosaic.width && y <= mosaic.height) colourTexel(picture, x, y, ramp, data, offset, column, height - 1 - row);
      else data.fill(0, offset, offset + 4);
    }
  }
}

/**
 * The view padded by `CPU_PAD`, and its image size: CSS pixels at `zoom`, the long edge at most `CPU_MAX_EDGE`, and at
 * most `PIXELS_PER_TEXEL` pixels per texel of `texelCss` CSS pixels.
 */
export function viewImage(bounds: Box, zoom: number, texelCss = 0): { box: Box; width: number; height: number } {
  let [west, south, east, north] = bounds;
  const padX = (east - west) * CPU_PAD, padY = (north - south) * CPU_PAD;
  west -= padX; east += padX;
  if (east - west > 360) { const middle = (west + east) / 2; west = middle - 180; east = middle + 180; }
  const shift = 360 * Math.round((west + east) / 720);
  west -= shift; east -= shift;
  south = Math.max(-MAX_LAT, south - padY); north = Math.min(MAX_LAT, north + padY);
  const world = 512 * 2 ** zoom, cssWidth = (east - west) / 360 * world, cssHeight = (mercY(north) - mercY(south)) / (2 * Math.PI) * world;
  const scale = Math.min(1, CPU_MAX_EDGE / Math.max(cssWidth, cssHeight), PIXELS_PER_TEXEL / texelCss);
  return { box: [west, south, east, north], width: Math.max(1, Math.round(cssWidth * scale)), height: Math.max(1, Math.round(cssHeight * scale)) };
}

const pictureKey = (picture: NumericPicture): string => [picture.width, picture.height, picture.offset, picture.scale, picture.rampLow, picture.rampSpan, picture.zeroNoLift,
  picture.hideNonPositive, picture.clearNoLift, picture.hazardShare, picture.nearestStatus, ...picture.noLift].join();

/**
 * Draws the numeric map where the GPU cannot run its shader: the view, coloured on the CPU by `colourView`,
 * as a MapLibre image under the labels. It colours again when the picture, ramp or grid changes and when the
 * camera settles; an opacity change only restyles. A failure calls `onFailed`.
 */
export function cpuLiftHost(map: Map): LiftLayerHost {
  const geometries = new WeakMap<Grid, GridGeometry>();
  let props: Props | null = null, key = '', drawn = -1, failed = false, moved = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const remove = () => {
    if (map.getLayer(ID)) map.removeLayer(ID);
    if (map.getSource(ID)) map.removeSource(ID);
  };
  const opacity = () => { if (map.getLayer(ID)) map.setPaintProperty(ID, 'raster-opacity', props?.opacity ?? 0); };
  /** The colouring in progress: rows up to `row` are done. */
  let job: { shown: Props; geometry: GridGeometry; box: Box; image: ImageData; row: number } | null = null;
  const fail = (shown: Props) => { failed = true; job = null; shown.onFailed?.(); };
  /** Colours the current view in slices of `SLICE_MS`, then shows it. */
  const step = () => {
    timer = undefined;
    const current = job;
    if (!current || failed) return;
    const { shown, geometry, box, image } = current, { mosaic, picture, grid } = shown, started = performance.now();
    try {
      while (current.row < image.height && performance.now() - started < SLICE_MS) {
        const to = Math.min(image.height, current.row + SLICE_ROWS);
        colourView(picture!, shown.ramp, mosaic!, grid!, geometry, box, image, current.row, to);
        current.row = to;
      }
      if (current.row < image.height) { timer = setTimeout(step, 0); return; }
      job = null;
      const [west, south, east, north] = box, coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[west, north], [east, north], [east, south], [west, south]];
      if (!map.getSource(ID)) {
        map.addSource(ID, { type: 'image', coordinates });
        const layer = previewRasterLayer(shown.opacity);
        map.addLayer({ ...layer, id: ID, source: ID, paint: { ...layer.paint, 'raster-opacity-transition': { duration: 0, delay: 0 } } }, seamInsertBefore(map));
      }
      map.getSource<ImageSource>(ID)!.updateImage({ image, coordinates });
      opacity();
    } catch { fail(shown); return; }
    if (drawn !== shown.mosaicSerial) { drawn = shown.mosaicSerial; shown.onDrawn?.(drawn); }
  };
  /** Starts colouring the latest props for the camera now, dropping any colouring in progress. */
  const start = () => {
    timer = undefined;
    const shown = props, { mosaic, grid } = shown ?? {};
    job = null; moved = false;
    if (!shown || !mosaic || !grid || failed) return;
    try {
      let geometry = geometries.get(grid);
      if (!geometry) geometries.set(grid, geometry = prepareGridGeometry(grid));
      const bounds = map.getBounds(), zoom = map.getZoom(), lat = (bounds.getSouth() + bounds.getNorth()) / 2;
      const texelMetres = (geometry.rotationAndMetrics(lat, (bounds.getWest() + bounds.getEast()) / 2)?.metersPerColumn ?? 0) * mosaic.stride;
      const { box, width, height } = viewImage([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], zoom, texelMetres / metresPerPixel(lat, zoom));
      job = { shown, geometry, box, image: new ImageData(width, height), row: 0 };
    } catch { fail(shown); return; }
    step();
  };
  const schedule = () => { clearTimeout(timer); timer = setTimeout(start, 0); };
  // A hidden picture (opacity 0) colours the new view once it shows again.
  const offSettle = onSettle(map, () => { if (props?.opacity) schedule(); else moved = true; });
  // A new style drops the source.
  const restore = () => { if (props) schedule(); };
  map.on('style.load', restore);
  return {
    show(next) {
      if (!next?.mosaic?.width || !next.mosaic.height || !next.picture || !next.grid) {
        props = null; key = ''; job = null;
        remove();
        return true;
      }
      const nextKey = `${next.mosaicSerial}|${next.rampSerial}|${pictureKey(next.picture)}`, same = props?.picture?.values === next.picture.values && props.grid === next.grid && key === nextKey;
      props = next; key = nextKey;
      if (same && !(moved && next.opacity) && map.getSource(ID)) opacity(); else schedule();
      return !failed;
    },
    destroy() {
      clearTimeout(timer); timer = undefined; job = null;
      offSettle(); map.off('style.load', restore);
      props = null;
      remove();
    }
  };
}
