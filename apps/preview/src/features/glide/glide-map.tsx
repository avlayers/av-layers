import type { GeoJSONSource, ImageSource, Map } from 'maplibre-gl';
import { render } from 'preact';
import { formatAltitude, type GeoPoint, type UnitSystem } from '@av/client';
import { Glyph } from '../../ui/glyphs';
import { maplibregl } from '../map/map-controller';
import { lonNear } from '../map/mercator';
import { rainCuffBeforeId, removeStyle } from '../sky/sky-layer-order';
import { contourLines } from '../sky/contours';
import type { GlideTerrain } from './glide-terrain';
import type { footprint, trace } from './glide-view';
import { formatClearance } from './glide-scale';

const fill = 'glide-area', edge = 'glide-edge', line = 'glide-line', casing = 'glide-casing';

/** A single texture below roads and labels. Only the path and its marker change on inspection. */
export function glideMap(map: Map, moveLaunch: (at: GeoPoint, done: boolean) => void, moveArrival: (at: GeoPoint) => void, reveal: () => void) {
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
  const start = new maplibregl.Marker({ element: launch, draggable: true });
  const end = new maplibregl.Marker({ element: tip, anchor: 'bottom', draggable: true });
  const cursor = document.createElement('div');
  cursor.className = 'glide-probe';
  const crosshair = new maplibregl.Marker({ element: cursor, anchor: 'bottom' });
  const point = (marker: typeof start) => {
    const { lat, lng } = marker.getLngLat();
    return { lat, lon: lonNear(lng, 0) };
  };
  launch.title = 'Drag launch';
  tip.title = 'Drag arrival';
  // Let the marker receive the first few pixels of movement before the browser starts a scroll.
  for (const marker of [launch, tip]) marker.addEventListener('touchstart', e => e.preventDefault(), { passive: false });
  launch.addEventListener('click', event => event.stopPropagation());
  tip.addEventListener('click', event => { event.stopPropagation(); moveArrival(point(end)); });
  start.on('drag', () => moveLaunch(point(start), false));
  start.on('dragend', () => moveLaunch(point(start), true));
  end.on('drag', () => moveArrival(point(end)));
  end.on('dragend', reveal);
  function separateLabels() {
    if (!tip.isConnected || !launch.isConnected) return;
    const a = map.project(start.getLngLat()), b = map.project(end.getLngLat());
    if (firstStep) {
      const next = map.project([firstStep[0]!, firstStep[1]!]);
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
      if (!at) { crosshair.remove(); return; }
      cursor.textContent = label ?? '';
      crosshair.setLngLat([at.lon, at.lat]);
      if (!cursor.isConnected) crosshair.addTo(map);
    },
    pending(value: boolean) {
      const opacity = value ? 0.3 : 1;
      if (map.getLayer(fill) && map.getPaintProperty(fill, 'raster-opacity') !== opacity) map.setPaintProperty(fill, 'raster-opacity', opacity);
    },
    ground(m: number | null, units: UnitSystem) {
      if (m === null) delete launch.dataset.ground;
      else launch.dataset.ground = formatAltitude(m, units) + ' MSL';
    },
    launch(at: GeoPoint | null) {
      if (!at) { start.remove(); return; }
      start.setLngLat([at.lon, at.lat]);
      if (!launch.isConnected) start.addTo(map);
    },
    clear() {
      clearTimeout(contourTimer);
      crosshair.remove();
      end.remove();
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
        const mask = new Uint8Array(size * size);
        for (let i = 0; i < mask.length; i++) mask[i] = area.image.data[4 * i + 3]! ? 1 : 0;
        const [[west, north], [east], [, south]] = corners;
        const coordinates = contourLines(mask, size, size, 0.5, (x, y) =>
          [west + (x + 0.5) / size * (east - west), north + (y + 0.5) / size * (south - north)]);
        map.getSource<GeoJSONSource>(edge)?.setData({ type: 'MultiLineString', coordinates });
        if (map.getLayer(edge)) map.setLayoutProperty(edge, 'visibility', 'visible');
      }, 120);
    },
    inspect(at: GeoPoint | null, flight: ReturnType<typeof trace>, units: UnitSystem, missing: string, minArrival: number, cached?: number | null) {
      firstStep = flight?.path[1]?.xy;
      direction.hidden = !firstStep;
      if (!at) { end.remove(); clearPath(); return; }
      if (!flight) clearPath();
      else {
        map.getSource<GeoJSONSource>(line)?.setData({ type: 'LineString', coordinates: flight.path.map(p => p.xy) });
        for (const id of [line, casing]) if (map.getLayoutProperty(id, 'visibility') === 'none') map.setLayoutProperty(id, 'visibility', 'visible');
      }
      const height = flight?.arrival ?? cached;
      tip.textContent = height == null ? missing : height > 0 ? formatClearance(height, units) + ' AGL' : 'Out of reach';
      tip.toggleAttribute('data-blocked', height == null || !(height >= minArrival));
      end.setLngLat([at.lon, at.lat]);
      if (!tip.isConnected) end.addTo(map);
      separateLabels();
    }
  };
}
