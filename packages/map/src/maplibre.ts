/** The land drawn by MapLibre. The stage has the camera and the input. */
import { Map as LibreMap, setWorkerUrl } from 'maplibre-gl';
import { latLon, WORLD, xy, zoomOf, type View } from '@av/pilot';
import type { LandTheme } from '@av/tokens';
import { viewBounds, WHOLE_WORLD, type Size } from './camera.ts';
import type { Name } from './names.ts';
import type { Credit, Ground, Photo } from './stage.ts';
import { landStyle } from './style.ts';

interface LandOptions {
  /** URL of MapLibre's worker script, from the bundler of the host. */
  readonly workerUrl: string;
  readonly look: LandTheme;
  /** Address of the height tiles. */
  readonly heights: string;
}
const RANKS: Readonly<Record<string, Name['rank']>> = {
  city: 0,
  town: 1,
  village: 2,
  hamlet: 3,
  suburb: 3,
  isolated_dwelling: 3
};
/** Summits below this rank of the tiles are named at a larger scale. */
const SMALL_PEAK = 3;

type Properties = Readonly<Record<string, unknown>>;
type Kind = Pick<Name, 'rank' | 'height'>;
/** What a feature of a tile is; null if it gets no name. */
const KINDS: Readonly<Record<string, (own: Properties) => Kind | null>> = {
  place: own => {
    const rank = RANKS[String(own['class'])];
    return rank === undefined ? null : { rank };
  },
  mountain_peak: own => {
    if (own['class'] !== 'peak' && own['class'] !== 'volcano') return null;
    return { rank: Number(own['rank'] ?? 9) > SMALL_PEAK ? 5 : 4, height: Number(own['ele'] ?? 0) };
  }
};
/** The source of the tiles with the names. */
const NAMES = 'land';
/** Tiles overlap. The same name twice within this many units is one, with the higher rank. */
const SAME = 8;
function namesIn(map: LibreMap): readonly Name[] {
  const found = new Map<string, Name>();
  for (const [sourceLayer, kindOf] of Object.entries(KINDS))
    for (const { geometry, properties } of map.querySourceFeatures(NAMES, { sourceLayer })) {
      const text = String(properties['name:latin'] ?? properties['name'] ?? '');
      const kind = text && geometry.type === 'Point' ? kindOf(properties) : null;
      if (!kind || geometry.type !== 'Point') continue;
      const [lon = 0, lat = 0] = geometry.coordinates;
      const at = xy(lat, lon);
      const key = `${text}|${Math.round(at[0] / SAME)}|${Math.round(at[1] / SAME)}`;
      const other = found.get(key);
      if (!other || kind.rank < other.rank) found.set(key, { text, at, ...kind });
    }
  return [...found.values()];
}
/** The tiles in view. */
function tilesIn(view: View, size: Size): string {
  const zoom = Math.floor(zoomOf(view.k));
  const side = WORLD / 2 ** zoom;
  return [zoom, ...viewBounds(view, size).map(edge => Math.floor(edge / side))].join();
}
const CREDITS: readonly Credit[] = [
  { name: 'OpenStreetMap', what: 'Map, © contributors', url: 'https://www.openstreetmap.org/copyright' },
  { name: 'OpenMapTiles', what: 'Map tiles, hosted by OpenFreeMap', url: 'https://openmaptiles.org' },
  { name: 'Mapterhorn', what: 'Heights of the map', url: 'https://mapterhorn.com/attribution' },
  { name: 'MapLibre', what: 'Draws the map', url: 'https://maplibre.org' }
];

/** Pauses before failed tiles are requested again, ms. The last one repeats. */
const PAUSES_MS = [2000, 5000, 15_000, 30_000, 60_000];
/** Sources that can be requested again. */
interface Refillable {
  readonly url?: string;
  readonly tiles?: string[];
  setUrl?(url: string): void;
  setTiles?(tiles: string[]): void;
}

class Land implements Ground {
  readonly el = Object.assign(document.createElement('div'), { className: 'map-land' });
  readonly range = WHOLE_WORLD;
  readonly credits = CREDITS;
  private readonly heights: string;
  private photo: Photo | null = null;
  private listener: () => void = () => {};
  private ground: LandTheme;
  /** Null until the size is known, and without WebGL. */
  private map: LibreMap | null = null;
  private isBroken = false;
  private known: readonly Name[] = [];
  /** The names in view can be others: a tile has arrived, or others are in view, which may come from memory without an event. */
  private isStale = true;
  private tiles = '';
  /** Versions of the picture: the latest one, and the one on the screen. */
  private version = 0;
  private shown = '';
  /** Sources with failed tiles, and how often in a row they were requested again. */
  private readonly lost = new Set<string>();
  private tries = 0;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  constructor({ look, heights }: Omit<LandOptions, 'workerUrl'>) {
    this.ground = look;
    this.heights = heights;
    addEventListener('online', this.again);
  }
  private start(density: number): LibreMap | null {
    if (this.isBroken) return null;
    try {
      const map = new LibreMap({
        container: this.el,
        style: landStyle(this.ground, this.heights, this.photo),
        interactive: false,
        attributionControl: false,
        /* the name of the whole map is on the stage */
        locale: { 'Map.Title': '' },
        trackResize: false,
        fadeDuration: 0,
        pixelRatio: density,
        maxTileCacheZoomLevels: 3,
        refreshExpiredTiles: false
      });
      map.on('data', event => {
        if (event.dataType !== 'source') return;
        if (event.sourceId === NAMES) this.isStale = true;
        this.version++;
        this.listener();
      });
      map.on('error', event => this.lose((event as { readonly sourceId?: string }).sourceId));
      map.on('idle', () => {
        if (!this.lost.size) this.tries = 0;
      });
      return map;
    } catch {
      this.isBroken = true;
      return null;
    }
  }
  private lose(source: string | undefined): void {
    if (!source) return;
    this.lost.add(source);
    if (navigator.onLine === false) return;
    this.waiting ??= setTimeout(this.again, PAUSES_MS[Math.min(this.tries, PAUSES_MS.length - 1)]);
  }
  private readonly again = (): void => {
    clearTimeout(this.waiting);
    this.waiting = undefined;
    if (!this.lost.size || navigator.onLine === false) return;
    this.tries++;
    for (const id of this.lost) {
      const source = this.map?.getSource(id) as Refillable | undefined;
      if (source?.url) source.setUrl?.(source.url);
      else if (source?.tiles) source.setTiles?.(source.tiles);
    }
    this.lost.clear();
  };
  resize(_width: number, _height: number, density: number): void {
    this.version++;
    if (this.map) {
      this.map.setPixelRatio(density);
      this.map.resize();
    } else this.map = this.start(density);
  }
  draw(view: View, size: Size): void {
    if (!this.map) return;
    const { x, y, k } = view;
    const { below, beside = 0 } = size;
    const { lat, lon } = latLon([x + beside / 2 / k, y + below / 2 / k]);
    const now = [lat, lon, k, this.version].join();
    if (now === this.shown) return;
    this.shown = now;
    const tiles = tilesIn(view, size);
    this.isStale ||= tiles !== this.tiles;
    this.tiles = tiles;
    this.map.jumpTo({ center: [lon, lat], zoom: zoomOf(k) });
    this.map.redraw();
  }
  look(next: LandTheme, photo: Photo | null = null): void {
    if (next === this.ground && photo === this.photo) return;
    this.ground = next;
    this.photo = photo;
    this.version++;
    this.map?.setStyle(landStyle(next, this.heights, this.photo), { diff: true });
  }
  names(): readonly Name[] {
    if (this.isStale && this.map?.getSource(NAMES)) {
      this.isStale = false;
      this.known = namesIn(this.map);
    }
    return this.known;
  }
  onChange(listener: () => void): void {
    this.listener = listener;
  }
}
export function createLand({ workerUrl, ...options }: LandOptions): Ground {
  setWorkerUrl(workerUrl);
  return new Land(options);
}
