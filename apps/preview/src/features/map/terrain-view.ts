import { LngLat, type Map, type RasterDEMTileSource } from 'maplibre-gl';
import { worldY } from './mercator';
import { TERRAIN_BACKDROP_ID, TERRAIN_RELIEF_ID, TERRAIN_SOURCE_ID } from './basemap';
import { DEM_PACK_ZOOM } from '@av/packs/sources';
import { online } from '../../platform/network';

/** Display only. Forecast levels and Glide heights stay in physical metres. */
export const TERRAIN_EXAGGERATION = 1.25;
const MESH = 'terrain-mesh';
const CAMERA = { terrainCamera: true };
const PITCH = 48;
const failures = new WeakMap<Map, () => void>();

// MapLibre 6.16 covers a 512 px DEM at z−1 and samples its z−2 parent.
// At 48° the far edge is 2.37 times farther from centre. Keep the usual
// fallback order if a 2.5× footprint might cross a parent tile boundary.
// Offline packs stop at DEM_PACK_ZOOM, so clamp there while offline.
function firstParent(map: Map): number | undefined {
  if (map.getPitch()) return;
  const raw = Math.floor(map.getZoom()) - 2;
  const z = online.peek() ? raw : Math.min(raw, DEM_PACK_ZOOM);
  if (z <= 5) return;
  const n = 2 ** z, bounds = map.getBounds();
  const fits = (a: number, b: number) => {
    const margin = (b - a) * 0.75;
    return b >= a && Math.floor(a - margin) === Math.floor(b + margin);
  };
  if (fits((bounds.getWest() + 180) / 360 * n, (bounds.getEast() + 180) / 360 * n) &&
      fits(worldY(bounds.getNorth(), n), worldY(bounds.getSouth(), n))) return z;
}

/** A level mesh is still waiting for coverage. Keep gestures, wind and Glide in 2D. */
export function terrainRaised(map: Map): boolean {
  const mesh = map.getTerrain?.();
  return !!mesh && mesh.exaggeration !== 0;
}

/** Includes exaggeration and any drawn parent. queryTerrainElevation also returns zero for missing data. */
export function drawnHeight(map: Map, lng: number, lat: number): number | undefined {
  return map.terrain?.getDrawnElevationForLngLat(new LngLat(lng, lat));
}

/** A renderer unable to follow the terrain must leave the whole picture flat. */
export function exitTerrain(map: Map): void {
  failures.get(map)?.();
}

/** One finger rotates and tilts around the current centre. A tap steps the tilt. */
function installOrbit(map: Map, button: HTMLElement, pad: HTMLElement, signal: AbortSignal, holdCentre: () => void): void {
  const listen = { signal };
  const move = (bearing: number, pitch: number, direct = false) => {
    if (!terrainRaised(map)) return;
    holdCentre();
    // Follow the finger on the next frame. Keep one gesture open across samples, even with reduced motion.
    const motion = direct ? { duration: 100, easing: () => 1, essential: true } : { duration: 180 };
    map.easeTo({ bearing, pitch: Math.max(0, Math.min(map.getMaxPitch(), pitch)), ...motion, easeId: MESH }, { terrainCamera: 'orbit' });
  };
  let drag: { id: number; x: number; y: number; bearing: number; pitch: number } | null = null, moved = false;
  pad.addEventListener('pointerdown', event => {
    if (event.button || !event.isPrimary || drag) return;
    moved = false;
    drag = { id: event.pointerId, x: event.clientX, y: event.clientY, bearing: map.getBearing(), pitch: map.getPitch() };
    pad.setPointerCapture(event.pointerId);
  }, listen);
  pad.addEventListener('pointermove', event => {
    if (drag?.id !== event.pointerId) return;
    const dx = event.clientX - drag.x, dy = event.clientY - drag.y;
    if (!moved && Math.hypot(dx, dy) < 4) return;
    moved = true;
    move(drag.bearing - dx, drag.pitch - dy / 2, true);
  }, listen);
  const release = (event: PointerEvent) => { if (drag?.id === event.pointerId) drag = null; };
  pad.addEventListener('lostpointercapture', release, listen);
  pad.addEventListener('pointercancel', release, listen);
  pad.addEventListener('click', event => {
    if (!event.detail || !moved) move(map.getBearing(), map.getPitch() >= 55 ? 20 : map.getPitch() + 15);
  }, listen);
  const key = (event: KeyboardEvent) => {
    if (!event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.defaultPrevented ||
        !event.key.startsWith('Arrow') || !terrainRaised(map)) return;
    event.preventDefault();
    const turn = event.key === 'ArrowRight' ? 15 : event.key === 'ArrowLeft' ? -15 : 0;
    move(map.getBearing() + turn, map.getPitch() + (turn ? 0 : event.key === 'ArrowUp' ? 10 : -10));
  };
  button.addEventListener('keydown', key, listen);
  pad.addEventListener('keydown', key, listen);
}

/** The map owns the camera and the mesh. Renderers follow its synchronous terrain event. */
export function installTerrainView(map: Map, button: HTMLButtonElement, pad: HTMLButtonElement, signal: AbortSignal, hint: (text: string) => void,
  holdCentre: () => void, prepare?: (signal: AbortSignal) => Promise<void>, glideOffset?: () => [number, number] | undefined) {
  let active = false, recovering = false, timeout: ReturnType<typeof setTimeout> | undefined;
  const paint = (on: boolean) => {
    active = on;
    button.setAttribute('aria-pressed', String(on));
    button.title = on ? 'Return to 2D' : 'View terrain in 3D';
    button.setAttribute('aria-label', on ? `Return to 2D, ${TERRAIN_EXAGGERATION}× relief` : button.title);
    button.textContent = on ? '2D' : '3D';
    if (on) {
      const scale = document.createElement('small');
      scale.textContent = `${TERRAIN_EXAGGERATION}×`;
      button.append(scale);
    } else if (pad.matches(':focus-visible')) button.focus({ preventScroll: true });
  };
  let pending: AbortController | undefined;
  let preparing = false;
  let restoreRange: (() => void) | undefined;
  let rangeRestored = false;
  const unlockRange = () => {
    restoreRange?.();
    restoreRange = undefined;
    rangeRestored = true;
    map.triggerRepaint();
  };
  const onIdle = () => check(false);
  const finish = () => {
    pending = undefined;
    restoreRange = undefined;
    rangeRestored = false;
    clearTimeout(timeout);
    map.getCanvasContainer().removeEventListener('pointerdown', cancel, true);
    map.off('movestart', cancel);
    map.off('render', covered);
    button.removeAttribute('aria-busy');
  };
  const cancel = () => { if (pending) flat(); };
  const flat = (north = false) => {
    if ((!active && !pending) || (recovering && !signal.aborted)) return;
    const request = pending, level = (active || north) && !signal.aborted;
    finish();
    paint(false);
    map.off('idle', onIdle);
    map.off('moveend', arm);
    map.off('style.load', restored);
    map.off('webglcontextlost', lost);
    if (recovering) return;
    if (level) { map.stop(); holdCentre(); }
    if (map.getLayer(TERRAIN_BACKDROP_ID)) map.removeLayer(TERRAIN_BACKDROP_ID);
    if (map.getTerrain()) {
      map.setTerrain(null);
      // MapLibre deletes its bound terrain framebuffer. Reset deck's cached binding too before wind resumes.
      const gl = map.getCanvas().getContext('webgl2');
      gl?.bindFramebuffer(gl.FRAMEBUFFER, null);
    }
    if (map.getSource(MESH)) map.removeSource(MESH);
    request?.abort();
    if (!level) return;
    const offset = !north && glideOffset?.();
    if (offset) map.easeTo({ pitch: 0, duration: 0, offset }, CAMERA);
    else map.jumpTo({ pitch: 0, ...(north && { bearing: 0 }) }, CAMERA);
  };
  // MapLibre destroys the style before reporting a lost context. Only the rebuilt style can drop the mesh.
  function lost() {
    recovering = true;
    rangeRestored = false;
    pending?.abort();
    clearTimeout(timeout);
    map.off('render', covered);
    map.off('idle', onIdle);
  }
  function restored() {
    recovering = false;
    failed();
  }
  function failed() {
    if ((!active && !pending) || recovering) return;
    flat();
    hint('3D unavailable');
  }
  function arm() {
    clearTimeout(timeout);
    timeout = setTimeout(() => check(true), 10000);
  }
  // Wait only for tiles in the view. A decoded parent counts. Idle or the deadline
  // can release a valid centre even if a peripheral tile never arrived.
  function covered() {
    rangeRestored = false;
    const index = map.terrain?.getCoverageIndex();
    if (!index) return;
    // Restore all zooms even if this tile stalls. The next frame can load
    // the coarse fallback and the detailed backdrop while coverage settles.
    if (restoreRange) {
      // Source metadata may arrive after a render already queued by the wind.
      if (!map.getSource<RasterDEMTileSource>(MESH)?.loaded()) return;
      unlockRange();
      return;
    }
    if (index.samplerPerTile.size === 0) return;
    for (const sampler of index.samplerPerTile.values()) if (!sampler) return;
    check();
  }
  function check(expired = false) {
    if (preparing || recovering || map.isMoving()) return;
    if (map.terrain?.getDrawnElevationForLngLat(map.getCenter()) === undefined) {
      if (!expired) {
        if (restoreRange) { unlockRange(); return; }
        if (rangeRestored) return;
      }
      restoreRange?.();
      restoreRange = undefined;
      failed();
      return;
    }
    restoreRange?.();
    restoreRange = undefined;
    clearTimeout(timeout);
    if (!pending) return;
    finish();
    holdCentre();
    paint(true);
    try {
      map.setTerrain({ source: MESH, exaggeration: TERRAIN_EXAGGERATION });
      if (!active) return;
      map.on('moveend', arm);
      arm();
      if (!map.getPitch()) map.easeTo({ pitch: PITCH, duration: 240, offset: glideOffset?.() ?? [0, 0] }, CAMERA);
    } catch { failed(); }
  }
  const toggle = () => {
    if (active || pending) { flat(); return; }
    const source = map.getSource<RasterDEMTileSource>(TERRAIN_SOURCE_ID)?.serialize();
    if (!source) { hint('3D unavailable'); return; }
    const request = pending = new AbortController();
    button.setAttribute('aria-busy', 'true');
    button.setAttribute('aria-label', 'Cancel 3D');
    button.title = 'Cancel 3D';
    button.textContent = '…';
    // A Glide pin captures the press without starting a map move.
    map.getCanvasContainer().addEventListener('pointerdown', cancel, true);
    map.on('movestart', cancel);
    map.on('webglcontextlost', lost);
    map.on('style.load', restored);
    const fail = () => { if (pending === request) failed(); };
    try {
      map.stop();
      const first = firstParent(map), { minzoom = 0, maxzoom } = source;
      const limit = maxzoom && !online.peek() ? Math.min(maxzoom, DEM_PACK_ZOOM) : maxzoom;
      if (first !== undefined && maxzoom && limit && first < maxzoom) {
        map.addSource(MESH, { ...source, minzoom: first, maxzoom: first });
        const mesh = map.getSource<RasterDEMTileSource>(MESH)!;
        restoreRange = () => { mesh.minzoom = minzoom; mesh.maxzoom = limit; };
      } else map.addSource(MESH, limit !== maxzoom ? { ...source, maxzoom: limit } : source);
      // The level mesh can load while the previous flat Field is still on screen.
      preparing = !!prepare;
      map.setTerrain({ source: MESH, exaggeration: 0 });
      if (!pending) return;
      if (!map.getTerrain()) { failed(); return; }
      // Newly exposed ground can precede the detailed relief. Use the mesh's
      // already decoded parents underneath, with the same nearest DEM sampling.
      map.addLayer({ id: TERRAIN_BACKDROP_ID, type: 'color-relief', source: MESH,
        paint: { 'color-relief-color': map.getPaintProperty(TERRAIN_RELIEF_ID, 'color-relief-color'), resampling: 'nearest' }
      }, TERRAIN_RELIEF_ID);
      map.on('idle', onIdle);
      map.on('render', covered);
      if (!prepare) { arm(); return; }
      timeout = setTimeout(fail, 5000);
      void prepare(request.signal).then(() => {
        if (pending !== request || recovering) return;
        preparing = false;
        arm();
        map.triggerRepaint();
      }, fail);
    } catch { fail(); }
  };
  installOrbit(map, button, pad, signal, holdCentre);
  button.addEventListener('click', toggle, { signal });
  failures.set(map, failed);
  signal.addEventListener('abort', () => { failures.delete(map); flat(); }, { once: true });
  return flat;
}
