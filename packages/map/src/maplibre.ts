/** The real land, drawn by MapLibre. It only paints: the camera and the fingers belong to the stage. */
import { Map as LibreMap, setWorkerUrl } from 'maplibre-gl';
import { latLon, xy } from '@av/pilot';
import { WHOLE_WORLD, zoomOf } from './camera.ts';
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

export function createLand({ workerUrl, look: first, photo = null }: LandOptions): Ground {
  setWorkerUrl(workerUrl);
  const el = Object.assign(document.createElement('div'), { className: 'map-land' });
  const listeners = new Set<() => void>();
  let look = first;
  let map: LibreMap | null = null;
  let broken = false;
  let names: readonly Name[] = [];
  let stale = true;
  let density = 2;

  const start = (): LibreMap | null => {
    if (broken) return null;
    let made: LibreMap;
    /* no WebGL on this phone: the forecast stands on plain paper */
    try {
      made = new LibreMap({
        container: el,
        style: landStyle(look, photo),
        interactive: false,
        attributionControl: false,
        trackResize: false,
        fadeDuration: 0,
        pixelRatio: density,
        maxTileCacheZoomLevels: 3,
        refreshExpiredTiles: false
      });
    } catch {
      broken = true;
      return null;
    }
    made.on('data', event => {
      if (event.dataType === 'source') {
        stale = true;
        for (const listener of listeners) listener();
      }
    });
    return made;
  };
  function read(): readonly Name[] {
    if (!map || !stale || !map.getSource('land')) return names;
    stale = false;
    const found = new Map<string, Name>();
    const add = (
      layer: string,
      make: (own: Readonly<Record<string, unknown>>) => Pick<Name, 'rank' | 'height'> | null
    ): void => {
      for (const { geometry, properties } of map!.querySourceFeatures('land', { sourceLayer: layer })) {
        const text = String(properties['name:latin'] ?? properties['name'] ?? '');
        const is = text && geometry.type === 'Point' ? make(properties) : null;
        if (!is || geometry.type !== 'Point') continue;
        const at = xy(geometry.coordinates[1]!, geometry.coordinates[0]!);
        const key = `${text}|${Math.round(at[0] / 8)}|${Math.round(at[1] / 8)}`;
        const old = found.get(key);
        if (!old || is.rank < old.rank) found.set(key, { text, at, ...is });
      }
    };
    add('place', own => {
      const rank = RANKS[String(own['class'])];
      return rank === undefined ? null : { rank };
    });
    add('mountain_peak', own =>
      own['class'] === 'peak' || own['class'] === 'volcano'
        ? { rank: Number(own['rank'] ?? 9) > SMALL_PEAK ? 5 : 4, height: Number(own['ele'] ?? 0) }
        : null
    );
    names = [...found.values()];
    return names;
  }
  return {
    el,
    range: WHOLE_WORLD,
    credits: [
      { name: 'OpenStreetMap', url: 'https://www.openstreetmap.org/copyright' },
      { name: 'OpenFreeMap', url: 'https://openfreemap.org' },
      { name: 'OpenMapTiles', url: 'https://openmaptiles.org' },
      { name: 'Mapterhorn', url: 'https://mapterhorn.com/attribution' },
      { name: 'MapLibre', url: 'https://maplibre.org' }
    ],
    resize(_width, _height, scale) {
      density = scale;
      if (map) {
        map.setPixelRatio(scale);
        map.resize();
      } else map = start();
    },
    draw({ x, y, k }, { below, beside = 0 }) {
      if (!map) return;
      const { lat, lon } = latLon([x + beside / 2 / k, y + below / 2 / k]);
      map.jumpTo({ center: [lon, lat], zoom: zoomOf(k) });
      map.redraw();
    },
    look(next) {
      if (next !== look) {
        look = next;
        map?.setStyle(landStyle(look, photo), { diff: true });
      }
    },
    names: read,
    onChange(listener) {
      listeners.add(listener);
    },
    destroy() {
      map?.remove();
      el.remove();
      listeners.clear();
    }
  };
}
