/** The real land, drawn by MapLibre. It only paints: the camera and the fingers belong to the stage. */
import { Map as LibreMap, setWorkerUrl } from 'maplibre-gl';
import { latLon, xy } from '@av/pilot';
import { WHOLE_WORLD, zoomOf, type Size, type View } from './camera.ts';
import type { Name } from './names.ts';
import type { Ground, GroundLook } from './stage.ts';
import { landStyle, type Photo } from './style.ts';

interface LandOptions {
  /** Address of MapLibre's worker script, from the host's bundler. */
  readonly workerUrl: string;
  readonly look: GroundLook;
  readonly photo?: Photo | null;
}
const RANKS: Readonly<Record<string, Name['rank']>> = {
  city: 0,
  town: 1,
  village: 2,
  hamlet: 3,
  suburb: 3,
  isolated_dwelling: 3
};
/** Summits lower than this step in the tiles' own ranking get their name later. */
const SMALL_PEAK = 3;

type Properties = Readonly<Record<string, unknown>>;
type Kind = Pick<Name, 'rank' | 'height'>;
/** What a point of a tile is, or null when nobody needs its name. */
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
/** Tiles overlap: a name twice within this many units is one, with the rank that counts more. */
const SAME = 8;
function namesIn(map: LibreMap): readonly Name[] {
  const found = new Map<string, Name>();
  for (const [sourceLayer, kindOf] of Object.entries(KINDS))
    for (const { geometry, properties } of map.querySourceFeatures('land', { sourceLayer })) {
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
const CREDITS = [
  { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
  { name: 'OpenFreeMap', url: 'https://openfreemap.org' },
  { name: 'OpenMapTiles', url: 'https://openmaptiles.org' },
  { name: 'Mapterhorn', url: 'https://mapterhorn.com/attribution' },
  { name: 'MapLibre', url: 'https://maplibre.org' }
];

/** What did not load is asked for again after these pauses, the last one over and over, ms. */
const PAUSES_MS = [2000, 5000, 15_000, 30_000, 60_000];
/** The sources of the land that can be asked again. */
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
  private readonly photo: Photo | null;
  private readonly listeners = new Set<() => void>();
  private ground: GroundLook;
  /** null until the size is known, and where a phone has no WebGL: the forecast stands on plain paper then. */
  private map: LibreMap | null = null;
  private isBroken = false;
  private known: readonly Name[] = [];
  /** New tiles came since the names were read. */
  private isStale = true;
  /** Counts what changes the picture besides the view, and what is on the screen. */
  private version = 0;
  private shown = '';
  /** Sources that lost something on the way, and how often in a row they were asked again. */
  private readonly lost = new Set<string>();
  private tries = 0;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  constructor(look: GroundLook, photo: Photo | null) {
    this.ground = look;
    this.photo = photo;
    addEventListener('online', this.again);
  }
  private start(density: number): LibreMap | null {
    if (this.isBroken) return null;
    try {
      const map = new LibreMap({
        container: this.el,
        style: landStyle(this.ground, this.photo),
        interactive: false,
        attributionControl: false,
        trackResize: false,
        fadeDuration: 0,
        pixelRatio: density,
        maxTileCacheZoomLevels: 3,
        refreshExpiredTiles: false
      });
      map.on('data', ({ dataType }) => {
        if (dataType !== 'source') return;
        this.isStale = true;
        this.version++;
        for (const listener of this.listeners) listener();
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
    this.waiting ??= setTimeout(this.again, PAUSES_MS[Math.min(this.tries, PAUSES_MS.length - 1)]);
  }
  private readonly again = (): void => {
    clearTimeout(this.waiting);
    this.waiting = undefined;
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
  draw({ x, y, k }: View, { below, beside = 0 }: Size): void {
    if (!this.map) return;
    const { lat, lon } = latLon([x + beside / 2 / k, y + below / 2 / k]);
    const view = [lat, lon, k, this.version].join();
    if (view === this.shown) return;
    this.shown = view;
    this.map.jumpTo({ center: [lon, lat], zoom: zoomOf(k) });
    this.map.redraw();
  }
  look(next: GroundLook): void {
    if (next === this.ground) return;
    this.ground = next;
    this.version++;
    this.map?.setStyle(landStyle(next, this.photo), { diff: true });
  }
  names(): readonly Name[] {
    if (this.isStale && this.map?.getSource('land')) {
      this.isStale = false;
      this.known = namesIn(this.map);
    }
    return this.known;
  }
  onChange(listener: () => void): void {
    this.listeners.add(listener);
  }
  destroy(): void {
    removeEventListener('online', this.again);
    clearTimeout(this.waiting);
    this.map?.remove();
    this.el.remove();
    this.listeners.clear();
  }
}
export function createLand({ workerUrl, look, photo = null }: LandOptions): Ground {
  setWorkerUrl(workerUrl);
  return new Land(look, photo);
}
