import { outlineMeetsView } from '@av/client';
import { unwrapped, type Turnpoint } from '@av/client/route/model';
import type { Map } from 'maplibre-gl';

/** Whether any part of the drawn route is on screen, on any world copy. */
export function inView(map: Map, points: readonly Turnpoint[]): boolean {
  const b = map.getBounds();
  return outlineMeetsView([unwrapped(points)], { west: b.getWest(), south: b.getSouth(), east: b.getEast(), north: b.getNorth() });
}

/** How long a route opened from a link keeps refitting while the strip fills in. */
const SETTLE_MS = 4000;

function routePad(map: Map) {
  const box = map.getContainer().getBoundingClientRect(), f = freeArea(map);
  return { box, top: f.top + 40, left: f.left + 40, bottom: Math.max(60, box.height - f.bottom + 24), right: Math.max(72, box.width - f.right + 40) };
}

/** Whether every turnpoint of `points` already sits inside the padded free area. */
function inFreeArea(map: Map, points: readonly Turnpoint[]): boolean {
  if (!inView(map, points)) return false;
  const { box, left, top, right: padR, bottom: padB } = routePad(map);
  const right = box.width - padR, bottom = box.height - padB;
  return left < right && top < bottom && points.every(point => {
    const p = map.project([point.lon, point.lat]);
    return p.x >= left && p.x <= right && p.y >= top && p.y <= bottom;
  });
}

/**
 * Fits the route now and again each time the strip changes height in the next few seconds (hour chips and the
 * profile arrive after the first fit), until the pilot moves the map or `stop` runs.
 */
export function fitSettled(map: Map, points: readonly Turnpoint[], host: HTMLElement, handoff = false): () => void {
  const maxZoom = handoff ? map.getZoom() : 12;
  const ensure = () => { if (!handoff || !inFreeArea(map, points)) fitRoute(map, points, maxZoom); };
  ensure();
  if (typeof ResizeObserver !== 'function') return () => {};
  let height = host.getBoundingClientRect().height;
  const observer = new ResizeObserver(() => {
    const next = host.getBoundingClientRect().height;
    if (Math.abs(next - height) < 1) return;
    height = next; ensure();
  });
  const stop = () => { observer.disconnect(); clearTimeout(timer); map.off('movestart', moved); };
  const moved = (event: { originalEvent?: unknown }) => { if (event.originalEvent) stop(); };
  const timer = setTimeout(stop, SETTLE_MS);
  observer.observe(host);
  map.on('movestart', moved);
  return stop;
}

/** Fits the route between the top bar, right rail and strip. */
export function fitRoute(map: Map, points: readonly Turnpoint[], maxZoom = 12): void {
  if (points.length < 2) return;
  const lats = points.map(p => p.lat), lons = unwrapped(points).map(p => p.lon);
  const { top, bottom, left, right } = routePad(map);
  map.fitBounds([[Math.min(...lons), Math.min(...lats)], [Math.max(...lons), Math.max(...lats)]], {
    padding: { top, bottom, left, right }, maxZoom, duration: 0
  });
}

/**
 * The map left to the route, in container pixels: below the top bar, left of the right rail, and beside the strip
 * where it is a side panel (a phone on its side) or above it where it runs along the bottom.
 */
export function freeArea(map: Map): { left: number; top: number; right: number; bottom: number } {
  const box = map.getContainer().getBoundingClientRect(), doc = map.getContainer().ownerDocument;
  const bar = doc.querySelector('#topbar')?.getBoundingClientRect(), strip = doc.querySelector('#route-strip')?.getBoundingClientRect();
  const top = bar && bar.height > 0 ? Math.max(0, bar.bottom - box.top) : 0;
  let right = box.width;
  for (const selector of ['#right-rail', '.sh-wind']) {
    const rail = doc.querySelector(selector)?.getBoundingClientRect();
    if (rail && rail.width > 0 && rail.left > box.left + box.width * 0.5) right = Math.min(right, rail.left - box.left);
  }
  if (strip && strip.top - box.top < box.height * 0.3 && strip.right < box.left + box.width * 0.6) return { left: strip.right - box.left, top, right, bottom: box.height };
  return { left: 0, top, right, bottom: Math.min(box.height, Math.max(top + 120, (strip?.top ?? box.top + box.height * 0.6) - box.top)) };
}
