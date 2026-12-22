import { LngLat, type Map, type RasterDEMTileSource } from 'maplibre-gl';
import { TERRAIN_BACKDROP_ID, TERRAIN_RELIEF_ID, TERRAIN_SOURCE_ID } from './basemap';

/** Display only. Forecast levels and Glide heights stay in physical metres. */
export const TERRAIN_EXAGGERATION = 1.25;
const MESH = 'terrain-mesh';
const CAMERA = { terrainCamera: true };
const PITCH = 48;
const failures = new WeakMap<Map, () => void>();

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
  const finish = () => {
    pending = undefined;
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
    map.off('idle', check);
    map.off('moveend', arm);
    map.off('style.load', restored);
    map.off('webglcontextlost', lost);
    map.off('webglcontextlost', cancel);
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
    clearTimeout(timeout);
    map.off('render', covered);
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
    timeout = setTimeout(check, 10000);
  }
  // Wait only for tiles in the view. A decoded parent counts. Idle or the deadline
  // can release a valid centre even if a peripheral tile never arrived.
  function covered() {
    const index = map.terrain?.getCoverageIndex();
    if (!index) return;
    for (const sampler of index.samplerPerTile.values()) if (!sampler) return;
    check();
  }
  function check() {
    if (recovering || map.isMoving()) return;
    if (map.terrain?.getDrawnElevationForLngLat(map.getCenter()) === undefined) { failed(); return; }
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
    map.on('webglcontextlost', cancel);
    const fail = () => { if (pending === request) failed(); };
    const warm = () => {
      if (pending !== request || recovering) return;
      try {
        map.stop();
        map.off('webglcontextlost', cancel);
        map.on('webglcontextlost', lost);
        map.on('style.load', restored);
        map.addSource(MESH, source);
        // Keep the ground level while the first DEM tiles arrive independently.
        map.setTerrain({ source: MESH, exaggeration: 0 });
        if (!pending) return;
        if (!map.getTerrain()) { failed(); return; }
        // Newly exposed ground can precede the detailed relief. Use the mesh's
        // already decoded parents underneath, with the same nearest DEM sampling.
        map.addLayer({ id: TERRAIN_BACKDROP_ID, type: 'color-relief', source: MESH,
          paint: { 'color-relief-color': map.getPaintProperty(TERRAIN_RELIEF_ID, 'color-relief-color'), resampling: 'nearest' }
        }, TERRAIN_RELIEF_ID);
        map.on('idle', check);
        map.on('render', covered);
        arm();
      } catch { failed(); }
    };
    timeout = setTimeout(fail, 5000);
    if (prepare) void prepare(request.signal).then(warm, fail);
    else warm();
  };
  installOrbit(map, button, pad, signal, holdCentre);
  button.addEventListener('click', toggle, { signal });
  failures.set(map, failed);
  signal.addEventListener('abort', () => { failures.delete(map); flat(); }, { once: true });
  return flat;
}
