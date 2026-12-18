import type { GeoJSONSource, ImageSource, Map } from 'maplibre-gl';
import { render } from 'preact';
import { formatAltitude, type GeoPoint, type UnitSystem } from '@av/client';
import { Glyph } from '../../ui/glyphs';
import { lonNear } from '../map/mercator';
import { rainCuffBeforeId, removeStyle } from '../sky/sky-layer-order';
import { contourLines } from '../sky/contours';
import type { GlideTerrain } from './glide-terrain';
import type { footprint, GlideFlight } from './glide-view';
import { formatClearance } from './glide-scale';

const fill = 'glide-area', edge = 'glide-edge', line = 'glide-line', casing = 'glide-casing';

/** A single texture below roads and labels. Only the path and its marker change on inspection. */
export function glideMap(map: Map, moveLaunch: (at: GeoPoint, done: boolean) => void, moveArrival: (at: GeoPoint, done: boolean) => void, reveal: () => void, interrupt: () => void) {
  const launch = document.createElement('div'), tip = document.createElement('div');
  launch.className = 'glide-origin';
  tip.className = 'glide-tip';
  render(<Glyph id="launch" width={26} height={26} />, launch);
  const direction = document.createElement('span');
  direction.className = 'glide-heading';
  direction.hidden = true;
  launch.append(direction);
  let firstStep: number[] | undefined;
  let contourTimer: ReturnType<typeof setTimeout> | undefined;
  let contourMask: Uint8Array | null = null;
  const cursor = document.createElement('div');
  cursor.className = 'glide-probe';
  let origin: GeoPoint | null = null, arrival: GeoPoint | null = null, probe: GeoPoint | null = null;
  let drag: { element: HTMLElement; id: number; x: number; y: number; dx: number; dy: number; moved: boolean } | undefined;

  function place(element: HTMLElement, at: GeoPoint | null) {
    if (!at) {
      if (drag?.element === element) drag = undefined;
      element.remove();
      return;
    }
    if (!element.isConnected) map.getContainer().append(element);
    const p = map.project([lonNear(at.lon, map.getCenter().lng), at.lat]);
    element.style.transform = `translate3d(${p.x}px,${p.y}px,0) translate(-50%,${element === launch ? '-50%' : '-100%'})`;
    return p;
  }

  launch.title = 'Drag launch';
  tip.title = 'Drag arrival';
  for (const element of [launch, tip]) {
    element.onpointerdown = event => {
      const at = element === launch ? origin : arrival;
      if (drag || !at || event.button !== 0 || !event.isPrimary) return;
      event.preventDefault();
      const p = map.project([lonNear(at.lon, map.getCenter().lng), at.lat]);
      element.setPointerCapture(event.pointerId);
      drag = { element, id: event.pointerId, x: event.clientX, y: event.clientY, dx: p.x - event.clientX, dy: p.y - event.clientY, moved: false };
    };
    element.onpointermove = event => {
      if (drag?.id !== event.pointerId || drag.element !== element) return;
      if (!drag.moved && Math.hypot(event.clientX - drag.x, event.clientY - drag.y) < 4) return;
      const { lat, lng } = map.unproject([event.clientX + drag.dx, event.clientY + drag.dy]);
      const at = { lat, lon: lonNear(lng, 0) };
      drag.moved = true;
      if (element === launch) {
        origin = at;
        place(launch, at);
        moveLaunch(at, false);
      } else {
        arrival = at;
        moveArrival(at, false);
      }
    };
    element.onpointerup = event => {
      if (drag?.id !== event.pointerId) return;
      const { moved } = drag;
      drag = undefined;
      if (element === launch) {
        if (moved && origin) moveLaunch(origin, true);
      } else if (arrival && moved) {
        moveArrival(arrival, true);
        reveal();
      }
    };
    element.onlostpointercapture = event => { if (drag?.id === event.pointerId) interrupt(); };
    element.onclick = event => event.stopPropagation();
  }

  function separateLabels() {
    if (probe) place(cursor, probe);
    if (!origin) return;
    const a = place(launch, origin), b = place(tip, arrival);
    if (!a || !b) return;
    if (firstStep) {
      const next = map.project([lonNear(firstStep[0]!, map.getCenter().lng), firstStep[1]!]);
      direction.style.transform = `rotate(${Math.atan2(next.y - a.y, next.x - a.x)}rad) translateX(19px)`;
    }
    const near = Math.abs(a.x - b.x) < 88 && Math.abs(a.y - b.y) < 64;
    tip.toggleAttribute('data-below', near && a.y <= b.y);
    launch.toggleAttribute('data-below', near && a.y > b.y);
  }
  const clearPath = () => {
    if (map.getLayer(line)) map.setLayoutProperty(line, 'visibility', 'none');
    if (map.getLayer(casing)) map.setLayoutProperty(casing, 'visibility', 'none');
  };

  return {
    separateLabels,
    probe(at: GeoPoint | null, label?: string) {
      tip.toggleAttribute('data-probe', !!at);
      cursor.textContent = label ?? '';
      probe = at;
      place(cursor, at);
    },
    status(pending: boolean, pinned: boolean) {
      // Touch browsers can send a synthetic hover between pointerup and click.
      tip.style.pointerEvents = pinned ? '' : 'none';
      const opacity = pending ? 0.3 : 1;
      if (map.getLayer(fill) && map.getPaintProperty(fill, 'raster-opacity') !== opacity) map.setPaintProperty(fill, 'raster-opacity', opacity);
    },
    ground(m: number | null, units: UnitSystem) {
      if (m === null) delete launch.dataset.ground;
      else launch.dataset.ground = formatAltitude(m, units) + ' MSL';
    },
    launch(at: GeoPoint | null) {
      drag = undefined;
      origin = at;
      place(launch, at);
    },
    clear() {
      clearTimeout(contourTimer);
      probe = arrival = null;
      place(cursor, null);
      place(tip, null);
      removeStyle(map, [line, casing, edge, fill], [line, edge, fill]);
    },
    draw(terrain: GlideTerrain, area: ReturnType<typeof footprint>, preview: boolean) {
      const { corners, size } = terrain;
      if (!map.getSource(fill)) {
        map.addSource(fill, { type: 'image', coordinates: corners });
        map.addLayer({ id: fill, type: 'raster', source: fill, paint: { 'raster-fade-duration': 0, 'raster-opacity': 1,
          'raster-opacity-transition': { duration: 0, delay: 0 } } }, rainCuffBeforeId(map));
        map.addSource(edge, { type: 'geojson', data: { type: 'MultiLineString', coordinates: [] } });
        map.addLayer({ id: edge, type: 'line', source: edge, paint: { 'line-color': '#16324f', 'line-width': 1.6, 'line-opacity': 0.8 } }, rainCuffBeforeId(map));
        map.addSource(line, { type: 'geojson', data: { type: 'MultiLineString', coordinates: [] } });
        for (const id of [casing, line]) {
          map.addLayer({ id, type: 'line', source: line, layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': id === line ? '#102947' : '#ffffff', 'line-width': id === line ? 3 : 6 } });
        }
      }
      map.getSource<ImageSource>(fill)!.updateImage({ image: area.image, coordinates: corners });
      // Only trace the perimeter when the pin and time slider have settled.
      clearTimeout(contourTimer);
      if (map.getLayoutProperty(edge, 'visibility') !== 'none') map.setLayoutProperty(edge, 'visibility', 'none');
      if (!preview) contourTimer = setTimeout(() => {
        const padded = size + 2;
        if (contourMask?.length !== padded * padded) contourMask = new Uint8Array(padded * padded);
        for (let y = 0; y < size; y++) {
          const row = (y + 1) * padded + 1;
          for (let x = 0; x < size; x++) {
            contourMask[row + x] = area.image.data[4 * (y * size + x) + 3] ? 1 : 0;
          }
        }
        const [[west, north], [east], [, south]] = corners;
        const coordinates = contourLines(contourMask, padded, padded, 0.5, (x, y) =>
          [west + (x - 0.5) / size * (east - west), north + (y - 0.5) / size * (south - north)]);
        map.getSource<GeoJSONSource>(edge)?.setData({ type: 'MultiLineString', coordinates });
        if (map.getLayer(edge)) map.setLayoutProperty(edge, 'visibility', 'visible');
      }, 120);
    },
    inspect(at: GeoPoint | null, flight: GlideFlight | null, units: UnitSystem, missing: string, minArrival: number, cached?: number | null) {
      firstStep = flight?.path[1]?.xy;
      direction.hidden = !firstStep;
      arrival = at;
      if (!at) { place(tip, null); clearPath(); return; }
      if (!flight) clearPath();
      else {
        map.getSource<GeoJSONSource>(line)?.setData({ type: 'LineString', coordinates: flight.path.map(p => p.xy) });
        for (const id of [line, casing]) if (map.getLayoutProperty(id, 'visibility') === 'none') map.setLayoutProperty(id, 'visibility', 'visible');
      }
      const height = flight?.arrival ?? cached;
      tip.textContent = height == null ? missing : height > 0 ? formatClearance(height, units) + ' AGL' : 'Out of reach';
      tip.toggleAttribute('data-blocked', height == null || !(height >= minArrival));
      separateLabels();
    }
  };
}
