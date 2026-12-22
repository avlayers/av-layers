import { previewRasterLayer, seamInsertBefore } from '@av/client';
import { prepareGridGeometry, type Grid, type GridGeometry } from '@av/contracts/geometry';
import type { ImageSource, Map } from 'maplibre-gl';
import { invMercY, lonNear, MAX_LAT, mercY, metresPerPixel } from '../map/mercator';
import { colourTexel, type NumericPicture } from './lift-colour';
import type { LiftLayerHost } from './lift-map-overlay';
import type { LiftMapLayerProps } from './lift-map-layer';

/** Longest edge of the coloured image in pixels; MapLibre scales it to the view (`raster-resampling` linear). */
export const CPU_MAX_EDGE = 512;
/** Image pixels per mosaic texel for the flat CPU fallback. */
const PIXELS_PER_TEXEL = 4;
/** A close slope can fit inside one GFS cell. Keep mask edges and hazard hatching visible there. */
const TERRAIN_MIN_EDGE = 256;
/** The image covers this share of the view past each edge, so a short pan finds colour before the next settle. */
const CPU_PAD = 0.15;
/** Main-thread time one colouring step may take before it yields to input and rendering. */
const SLICE_MS = 8;
/** Pixels coloured between clock checks: about 1.5 ms on a phone at 6× CPU throttle. */
const CHECK_PIXELS = 2048;
/** Pixels between projected lattice nodes; texel coordinates between nodes are bilinear, like the GPU mesh's every 4 texels. */
const LATTICE = 8;
const ID = 'av-lift-cpu';

type Placement = NonNullable<LiftMapLayerProps['mosaic']>;
/** west, south, east, north; east > west, longitudes continuous. */
type Box = readonly [number, number, number, number];
type Props = Omit<LiftMapLayerProps, 'beforeId'>;
type Pixels = Pick<ImageData, 'width' | 'height' | 'data'>;

/**
 * Lattice nodes for one view: grid positions every `LATTICE` image pixels, filled in row order as colouring needs
 * them. They depend only on the view, image size, grid and mosaic placement, so a new picture of the same mosaic
 * and view reuses them.
 */
interface Lattice { columns: number; rows: number; done: number; gridX: Float64Array; tx: Float64Array; ty: Float64Array }

/** Empty lattice nodes for a `width` × `height` image. */
export function createLattice(width: number, height: number): Lattice {
  const columns = Math.floor((width - 1) / LATTICE) + 2, rows = Math.floor((height - 1) / LATTICE) + 2, size = columns * rows;
  return { columns, rows, done: 0, gridX: new Float64Array(size), tx: new Float64Array(size), ty: new Float64Array(size) };
}

/**
 * Colours `picture` into `image`, whose pixels sit evenly in Web Mercator over `box`, as the numeric
 * map's shader would draw it there: each pixel centre goes lon/lat → grid (`geometry`, any projection)
 * → mosaic texel → `colourTexel`. Grid positions come from `lattice` (filled here as far as the rows need);
 * pixels off the mosaic stay clear. Colours rows `from` … `to` − 1 only, so a caller can spread the work.
 */
export function colourView(picture: NumericPicture, ramp: Uint8Array, mosaic: Placement, grid: Grid, geometry: GridGeometry, box: Box, image: Pixels, from = 0, to = image.height,
  lattice: Lattice = createLattice(image.width, image.height)): void {
  const { width, height, data } = image, [west, south, east, north] = box, top = mercY(north), span = top - mercY(south);
  const { columns, gridX, tx, ty } = lattice;
  const { stride, originX, originY } = mosaic, levelWidth = stride === 1 ? grid.width : Math.ceil(grid.width / stride);
  const node = (value: number) => stride === 1 ? value : (value - (stride - 1) / 2) / stride;
  // Longitudes near the grid's own centre keep a regional grid continuous across the antimeridian.
  const centre = geometry.gridToGeographic((grid.width - 1) / 2, (grid.height - 1) / 2)?.lon ?? 0;
  // Lattice rows are filled in order, so a wrapped grid's columns stay continuous down the view as well as along it.
  for (const last = Math.min(lattice.rows - 1, Math.floor((to - 1) / LATTICE) + 1); lattice.done <= last; lattice.done++) {
    const row = lattice.done, lat = invMercY(top - (row * LATTICE + 0.5) / height * span);
    for (let column = 0; column < columns; column++) {
      const index = row * columns + column, point = geometry.geographicToGrid(lat, lonNear(west + (column * LATTICE + 0.5) / width * (east - west), centre));
      if (!point) { gridX[index] = tx[index] = ty[index] = NaN; continue; }
      let x = point.x;
      // A wrapped grid's columns restart at its seam: keep them continuous along the lattice.
      const previous = column ? gridX[index - 1]! : row ? gridX[index - columns]! : NaN;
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

/** The padded view and its image size, bounded by the CSS size, mosaic resolution and `CPU_MAX_EDGE`. */
export function viewImage(bounds: Box, zoom: number, texelCss = 0, terrain = false): { box: Box; width: number; height: number } {
  let [west, south, east, north] = bounds;
  const padX = (east - west) * CPU_PAD, padY = (north - south) * CPU_PAD;
  west -= padX; east += padX;
  if (east - west > 360) { const middle = (west + east) / 2; west = middle - 180; east = middle + 180; }
  const shift = 360 * Math.round((west + east) / 720);
  west -= shift; east -= shift;
  south = Math.max(-MAX_LAT, south - padY); north = Math.min(MAX_LAT, north + padY);
  const world = 512 * 2 ** zoom, cssWidth = (east - west) / 360 * world, cssHeight = (mercY(north) - mercY(south)) / (2 * Math.PI) * world;
  const edge = Math.max(1, cssWidth, cssHeight);
  const scale = Math.min(1, CPU_MAX_EDGE / edge, Math.max(terrain ? TERRAIN_MIN_EDGE / edge : 0, PIXELS_PER_TEXEL / texelCss));
  return { box: [west, south, east, north], width: Math.max(1, Math.round(cssWidth * scale)), height: Math.max(1, Math.round(cssHeight * scale)) };
}

const pictureKey = (picture: NumericPicture): string => [picture.width, picture.height, picture.offset, picture.scale, picture.rampLow, picture.rampSpan, picture.zeroNoLift,
  picture.hideNonPositive, picture.clearNoLift, picture.hazardShare, picture.nearestStatus, ...picture.noLift].join();

/** Runs `task` as a new task, after input and rendering get their turn. */
type PostTask = (task: () => void) => void;

/** Posts tasks through a MessageChannel, which, unlike nested `setTimeout(0)`, is not clamped to 4 ms. */
function messageTasks(): { post: PostTask; close(): void } {
  if (typeof MessageChannel !== 'function') return { post: task => { setTimeout(task, 0); }, close() {} };
  const channel = new MessageChannel(), queue: (() => void)[] = [];
  channel.port1.onmessage = () => queue.shift()?.();
  // Node only: a waiting port must not keep a test process alive.
  (channel.port1 as { unref?: () => void }).unref?.();
  return { post: task => { queue.push(task); channel.port2.postMessage(null); }, close: () => { queue.length = 0; channel.port1.close(); } };
}

/** Attempts in a row that may fail before the host gives up; a success resets the count. */
const ATTEMPTS = 3;
/** Wait before trying again after a failed attempt, when no settle or new picture comes first. */
const RETRY_MS = 1000;

/**
 * Draws the numeric map over terrain or after a shader failure. MapLibre places the image under the labels.
 * A new picture, ramp, grid or settled camera triggers colouring. Opacity changes only restyle.
 * Flat fallback finishes each colouring to avoid starvation during a scrub. Terrain keeps the last accepted picture.
 * For terrain entry, signal readiness after the first image upload or immediately when hidden.
 * `ATTEMPTS` consecutive failures call `onFailed`. `post` schedules each slice (tests pass their own).
 */
export function cpuLiftHost(map: Map, post?: PostTask, ready?: () => void): LiftLayerHost {
  const draping = () => !!ready || !!map.getTerrain();
  const prepared = () => { ready?.(); ready = undefined; };
  const tasks = post ? { post, close() {} } : messageTasks();
  const geometries = new WeakMap<Grid, GridGeometry>();
  /** Latest props, and the props and key of the colouring in progress or last shown. */
  let props: Props | null = null, key = '', coloured: Props | null = null, colouredKey = '';
  /** The camera settled while hidden: the shown image is for an older view. */
  let stale = false, failed = false, destroyed = false, failures = 0, drawn = -1;
  /** A new colouring is wanted once the one in progress finishes; a start task is queued. */
  let wanted = false, queued = false;
  let retry: ReturnType<typeof setTimeout> | undefined;
  /** Shown image, and the one before it, coloured into next when its size fits (MapLibre keeps the shown one). */
  let front: ImageData | null = null, spare: ImageData | null = null;
  let lattice: { key: string; grid: Grid; nodes: Lattice } | null = null;
  const remove = () => {
    if (map.getLayer(ID)) map.removeLayer(ID);
    if (map.getSource(ID)) map.removeSource(ID);
  };
  const opacity = () => { if (map.getLayer(ID)) map.setPaintProperty(ID, 'raster-opacity', props?.opacity ?? 0); };
  /** The colouring in progress: rows up to `row` are done. */
  let job: { shown: Props; geometry: GridGeometry; box: Box; image: ImageData; nodes: Lattice; row: number } | null = null;
  /** A throw: try again on the next settle, picture or `RETRY_MS`, or give up after `ATTEMPTS` in a row. */
  const failure = (shown: Props) => {
    job = null; coloured = null; colouredKey = '';
    if (++failures < ATTEMPTS) { clearTimeout(retry); retry = setTimeout(request, RETRY_MS); return; }
    failed = true; shown.onFailed?.();
  };
  const request = () => {
    clearTimeout(retry); retry = undefined;
    wanted = true;
    if (!job && !queued && !failed && !destroyed) { queued = true; tasks.post(start); }
  };
  /** Colours the current job in slices of about `SLICE_MS`, then shows it and starts any newer request. */
  const step = (current: NonNullable<typeof job>) => {
    if (job !== current || failed || destroyed) return;
    const { shown, geometry, box, image, nodes } = current, { mosaic, picture, grid } = shown, started = performance.now();
    // About `CHECK_PIXELS` between clock checks, so a slice overshoots `SLICE_MS` by little.
    const rows = Math.max(1, Math.floor(CHECK_PIXELS / image.width));
    try {
      while (current.row < image.height && performance.now() - started < SLICE_MS) {
        const to = Math.min(image.height, current.row + rows);
        colourView(picture!, shown.ramp, mosaic!, grid!, geometry, box, image, current.row, to, nodes);
        current.row = to;
      }
      if (current.row < image.height) { tasks.post(() => step(current)); return; }
      job = null;
      const [west, south, east, north] = box, coordinates: [[number, number], [number, number], [number, number], [number, number]] = [[west, north], [east, north], [east, south], [west, south]];
      if (!map.getSource(ID)) map.addSource(ID, { type: 'image', coordinates });
      if (!map.getLayer(ID)) {
        const layer = previewRasterLayer(shown.opacity);
        map.addLayer({ ...layer, id: ID, source: ID, paint: { ...layer.paint, 'raster-opacity-transition': { duration: 0, delay: 0 } } }, seamInsertBefore(map));
        if (!map.getLayer(ID)) { failure(shown); return; }
      }
      map.getSource<ImageSource>(ID)!.updateImage({ image, coordinates });
      spare = front; front = image;
      opacity();
    } catch { failure(shown); return; }
    failures = 0;
    prepared();
    if (drawn !== shown.mosaicSerial) { drawn = shown.mosaicSerial; shown.onDrawn?.(drawn); }
    if (wanted) request();
  };
  /** Starts colouring the latest props for the camera now. */
  const start = () => {
    queued = false;
    if (!wanted || job || failed || destroyed) return;
    wanted = false; stale = false;
    const shown = props, { mosaic, grid } = shown ?? {};
    if (!shown || !mosaic || !grid) return;
    try {
      let geometry = geometries.get(grid);
      if (!geometry) geometries.set(grid, geometry = prepareGridGeometry(grid));
      const bounds = map.getBounds(), zoom = map.getZoom(), lat = (bounds.getSouth() + bounds.getNorth()) / 2;
      const texelMetres = (geometry.rotationAndMetrics(lat, (bounds.getWest() + bounds.getEast()) / 2)?.metersPerColumn ?? 0) * mosaic.stride;
      const { box, width, height } = viewImage([bounds.getWest(), bounds.getSouth(), bounds.getEast(), bounds.getNorth()], zoom, texelMetres / metresPerPixel(lat, zoom), draping());
      // An hour step on a still camera reuses the lattice: only the colours change.
      const latticeKey = `${box.join()}|${width}x${height}|${mosaic.stride},${mosaic.originX},${mosaic.originY}`;
      if (lattice?.key !== latticeKey || lattice.grid !== grid) lattice = { key: latticeKey, grid, nodes: createLattice(width, height) };
      const image = spare?.width === width && spare.height === height ? spare : new ImageData(width, height);
      spare = null;
      coloured = shown; colouredKey = key;
      job = { shown, geometry, box, image, nodes: lattice.nodes, row: 0 };
    } catch { failure(shown); return; }
    step(job);
  };
  // A new style drops the source.
  const restore = () => { if (props) { coloured = null; colouredKey = ''; request(); } };
  map.on('style.load', restore);
  return {
    show(next) {
      if (!next?.mosaic?.width || !next.mosaic.height || !next.picture || !next.grid) {
        props = null; key = ''; coloured = null; colouredKey = ''; job = null; wanted = false;
        remove();
        prepared();
        return true;
      }
      const nextKey = `${next.mosaicSerial}|${next.rampSerial}|${pictureKey(next.picture)}`;
      // Compared with the colouring in progress too, so a repeat call does not restart the first image.
      const same = coloured?.picture?.values === next.picture.values && coloured.grid === next.grid && colouredKey === nextKey;
      // The overlay rejects superseded serials. Leave its matching image on the mesh until the latest is ready.
      if (!same && job && draping()) { spare = job.image; job = null; coloured = null; }
      props = next; key = nextKey;
      if (!next.opacity) prepared();
      if (same && !(stale && next.opacity)) { wanted = false; opacity(); }
      else {
        if (!next.opacity) opacity();
        request();
      }
      return !failed;
    },
    // A hidden picture (opacity 0) colours the new view once it shows again.
    settle() { if (!props) return; stale = true; if (props.opacity) request(); },
    destroy() {
      destroyed = true; clearTimeout(retry); job = null;
      tasks.close(); map.off('style.load', restore);
      props = null;
      remove();
    }
  };
}
