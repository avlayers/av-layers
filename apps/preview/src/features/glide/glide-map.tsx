import type { GeoJSONSource, ImageSource, Map } from 'maplibre-gl';
import { render } from 'preact';
import { formatAltitude, type DisplayUnits, type GeoPoint } from '@av/client';
import { Glyph } from '../../ui/glyphs';
import { lonNear } from '../map/mercator';
import { exitTerrain, terrainRaised } from '../map/terrain-view';
import { rainCuffBeforeId, removeStyle } from '../sky/sky-layer-order';
import { contourLines } from '../sky/contours';
import type { GlideTerrain } from './glide-terrain';
import { lowPoint, type footprint, type GlideFlight } from './glide-view';
import { formatClearance, lowM } from './glide-scale';

const fill = 'glide-area', edge = 'glide-edge', line = 'glide-line', casing = 'glide-casing';

/** A single texture below roads and labels. Only the path and its marker change on inspection. */
export function glideMap(map: Map, moveLaunch: (at: GeoPoint, done: boolean) => void, moveArrival: (at: GeoPoint, done: boolean) => void, reveal: () => void, interrupt: () => void) {
  const el = (cls: string, tag = 'div') => { const d = document.createElement(tag); d.className = cls; return d; };
  const launch = el('glide-origin'), tip = el('glide-tip'), direction = el('glide-heading', 'span'), cursor = el('glide-probe');
  render(<Glyph id="launch" width={26} height={26} />, launch);
  direction.hidden = true;
  launch.append(direction);
  let flight: GlideFlight | null = null, minimum = 0;
  let removeFlight: (() => void) | undefined;
  let generation = 0;
  let contourTimer: ReturnType<typeof setTimeout> | undefined;
  let contourMask: Uint8Array | null = null;
  let origin: GeoPoint | null = null, arrival: GeoPoint | null = null, probe: GeoPoint | null = null;
  let drag: { element: HTMLElement; id: number; x: number; y: number; dx: number; dy: number; moved: boolean } | undefined;

  const project = (lon: number, lat: number) => map.project([lonNear(lon, map.getCenter().lng), lat]);
  function place(element: HTMLElement, at: GeoPoint | null) {
    if (!at) {
      if (drag?.element === element) drag = undefined;
      element.remove();
      return;
    }
    if (!element.isConnected) map.getCanvasContainer().append(element);
    const p = project(at.lon, at.lat);
    element.style.transform = `translate3d(${p.x}px,${p.y}px,0) translate(-50%,${element === launch ? '-50%' : '-100%'})`;
    return p;
  }

  launch.title = 'Drag launch';
  tip.title = 'Drag arrival';
  for (const element of [launch, tip]) {
    // Let the map see both fingers, even when one lands on a pin.
    element.ontouchstart = event => { if (event.touches.length === 1) event.stopPropagation(); };
    element.onpointerdown = event => {
      const at = element === launch ? origin : arrival;
      if (drag || !at || event.button !== 0 || !event.isPrimary || event.ctrlKey || event.shiftKey || event.metaKey) return;
      event.preventDefault();
      const p = project(at.lon, at.lat);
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
        map.triggerRepaint();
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
    const firstStep = flight?.path[1]?.xy;
    if (firstStep) {
      const next = project(firstStep[0]!, firstStep[1]!);
      direction.style.transform = `rotate(${Math.atan2(next.y - a.y, next.x - a.x)}rad) translateX(19px)`;
    }
    const stacked = Math.abs(a.x - b.x) < 88;
    const dy = Math.abs(a.y - b.y), near = stacked && dy < 64;
    const raised = !!flight && terrainRaised(map);
    // Keep a stacked arrival on the far side of its pin as pitch compresses the gap.
    tip.toggleAttribute('data-below', near || (stacked && raised) ? a.y <= b.y : raised);
    // A close pair shares screen pixels. Slide only the badge beyond the launch disc.
    tip.style.setProperty('--gap', (stacked ? Math.max(9, 19 - dy) : 9) + 'px');
    launch.toggleAttribute('data-below', near && a.y > b.y);
  }
  function groundTrack() {
    if (map.getLayer(line)) map.setPaintProperty(line, 'line-dasharray', terrainRaised(map) ? [3, 2] : undefined);
  }
  function terrain() {
    if (map.getTerrain()?.exaggeration === 0) return;
    const ticket = ++generation;
    removeFlight?.();
    removeFlight = undefined;
    if (!origin) return;
    groundTrack();
    separateLabels();
    if (!map.getTerrain()) return;
    void import('./glide-flight').then(({ glideFlight }) => {
      if (ticket === generation) removeFlight = glideFlight(map, () => drag?.moved ? null : flight, () => minimum, lowM, lowPoint, separateLabels);
    }).catch(() => { if (ticket === generation) exitTerrain(map); });
  }
  const showPath = (on: boolean) => {
    for (const id of [line, casing]) if (map.getLayer(id)) map.setLayoutProperty(id, 'visibility', on ? 'visible' : 'none');
  };

  return {
    editing: () => !!drag,
    separateLabels,
    terrain,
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
    ground(m: number | null, units: DisplayUnits) {
      if (m === null) delete launch.dataset.ground;
      else launch.dataset.ground = formatAltitude(m, units) + ' MSL';
    },
    launch(at: GeoPoint | null) {
      drag = undefined;
      const changed = !!origin !== !!at;
      origin = at;
      place(launch, at);
      if (changed) terrain();
    },
    clear() {
      clearTimeout(contourTimer);
      flight = probe = arrival = null;
      place(cursor, null);
      place(tip, null);
      removeStyle(map, [line, casing, edge, fill], [line, edge, fill]);
    },
    draw(terrain: GlideTerrain, area: ReturnType<typeof footprint>, preview: boolean) {
      const { corners, size } = terrain;
      if (!map.getSource(fill)) {
        const before = rainCuffBeforeId(map);
        map.addSource(fill, { type: 'image', coordinates: corners });
        map.addLayer({ id: fill, type: 'raster', source: fill, paint: { 'raster-fade-duration': 0, 'raster-opacity': 1,
          'raster-opacity-transition': { duration: 0, delay: 0 } } }, before);
        for (const s of [edge, line]) map.addSource(s, { type: 'geojson', data: { type: 'MultiLineString', coordinates: [] } });
        map.addLayer({ id: edge, type: 'line', source: edge, paint: { 'line-color': '#16324f', 'line-width': 1.6, 'line-opacity': 0.8 } }, before);
        for (const id of [casing, line]) {
          map.addLayer({ id, type: 'line', source: line, layout: { 'line-cap': 'round', 'line-join': 'round' },
            paint: { 'line-color': id === line ? '#102947' : '#ffffff', 'line-width': id === line ? 3 : 6 } });
        }
        if (terrainRaised(map)) groundTrack();
      }
      map.getSource<ImageSource>(fill)!.updateImage({ image: area.image, coordinates: corners });
      // Only trace the perimeter when the pin and time slider have settled.
      clearTimeout(contourTimer);
      if (map.getLayer(edge)) map.setLayoutProperty(edge, 'visibility', 'none');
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
    inspect(at: GeoPoint | null, current: GlideFlight | null, units: DisplayUnits, missing: string, minArrival: number, cached?: number | null) {
      flight = current;
      minimum = minArrival;
      direction.hidden = !flight;
      arrival = at;
      if (!at) { place(tip, null); showPath(false); return; }
      if (!flight) showPath(false);
      else {
        map.getSource<GeoJSONSource>(line)?.setData({ type: 'LineString', coordinates: flight.path.map(p => p.xy) });
        showPath(true);
      }
      const height = flight?.arrival ?? cached;
      tip.textContent = height == null ? missing : height > 0 ? formatClearance(height, units) + ' AGL' : 'Out of reach';
      tip.toggleAttribute('data-blocked', height == null || !(height >= minArrival));
      separateLabels();
    }
  };
}
