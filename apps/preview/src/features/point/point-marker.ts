import type { GeoPoint } from '@av/client';
import { nearestLon } from '../map/mercator';

interface ProjectableMap {
  project(lngLat: [number, number]): { x: number; y: number };
  getCenter(): { lng: number };
  getContainer(): Pick<HTMLElement, 'append'>;
}

export interface PointMarker {
  show(point: GeoPoint): void;
  sync(): void;
  clear(): void;
  dispose(): void;
}

/** Persistent map target dot anchored to the selected Windgram coordinate while open. */
export function createPointMarker(map: ProjectableMap, doc: Document = document): PointMarker {
  let point: [number, number] | null = null;
  let marker: HTMLElement | null = null;
  let disposed = false;

  const ensureElement = (): HTMLElement => {
    if (marker) return marker;
    const dot = doc.createElement('div');
    dot.className = 'point-marker';
    dot.setAttribute('aria-hidden', 'true');
    map.getContainer().append(dot);
    marker = dot;
    return dot;
  };

  const sync = (): void => {
    if (disposed || !point) return;
    const dot = ensureElement();
    const projected = map.project([nearestLon(point[0], map.getCenter().lng), point[1]]);
    if (!Number.isFinite(projected.x) || !Number.isFinite(projected.y)) return;
    const x = Math.round(projected.x * 10) / 10;
    const y = Math.round(projected.y * 10) / 10;
    dot.style.transform = `translate3d(${x}px, ${y}px, 0) translate(-50%, -50%)`;
  };

  const clear = (): void => {
    point = null;
    marker?.remove();
    marker = null;
  };

  return {
    show(next) {
      if (disposed || !Number.isFinite(next.lat) || !Number.isFinite(next.lon)) return;
      point = [next.lon, next.lat];
      sync();
    },
    sync,
    clear,
    dispose() {
      disposed = true;
      clear();
    }
  };
}
