import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map, MapEventType, MapMouseEvent } from 'maplibre-gl';
import type { ChannelView } from '../../channels/channel';
import { COARSE_MEDIA } from '../../platform/layout';
import { glyphHtml } from '../../ui/glyphs';
import { themeOption, type MapTheme } from '../../themes/registry';
import { sameDisplayUnits, type DisplayUnits } from '@av/client';
import { barbGeometry } from '@av/windgram/wind-barb';
import { windBarbSpeedColor } from '@av/contracts/units';
import { invMercY, lonNear, mercY } from '../map/mercator';
import { effectiveMapTheme } from '../map/basemap';
import { googleMapsLink } from '../point/elsewhere';
import { cumulativeM, MAX_TURNPOINTS, simplify, unwrapped, type Turnpoint } from '@av/client/route/model';
import { distanceText } from '../../ui/distance';
import type { FaiMapOverlay } from './route-fai';

const SOURCE = 'av-route', CURSOR_SOURCE = 'av-route-cursor', READING_SOURCE = 'av-route-reading', READING = 'av-route-reading-line', READING_DASH = 'av-route-reading-dash', BARBS = 'av-route-barbs', WIND = 'av-route-wind', CASING = 'av-route-casing', LINE = 'av-route-line', ARROWS = 'av-route-arrows', MID = 'av-route-mid';
const TP = 'av-route-tp', LABEL = 'av-route-tp-label', CURSOR = 'av-route-cursor-dot', CHEVRON = 'av-route-chevron', WIND_ARROW = 'av-route-wind-arrow', START = 'av-route-start', GOAL = 'av-route-goal';
const LEG = 'av-route-leg';
const LAYERS = [CASING, LINE, READING, READING_DASH, BARBS, WIND, ARROWS, LEG, MID, TP, LABEL, CURSOR];
/** Handle hit radius in CSS pixels; a finger needs more than a mouse. */
const HIT_TOUCH = 22, HIT_MOUSE = 11;
/** A leg shorter than this on screen shows no insert handle; a finger needs a longer leg to tell it from its ends. */
const MID_MIN_MOUSE = 96, MID_MIN_TOUCH = 140;
const LONG_PRESS_MS = 500, SLOP_PX = 8, DRAW_TOLERANCE_PX = 15, DRAW_MIN_PX = 30;

interface EditorOptions {
  readonly map: Map;
  readonly theme: MapTheme;
  /** The launch a drop at `at` lands on, or null. */
  snap(at: { lat: number; lon: number }, zoom: number): (Turnpoint & { readonly altitude?: number }) | null;
  /** The pilot has picked up a handle, before its first move. */
  onPickup(): void;
  /** A finished edit: the whole new route. */
  onEdit(points: Turnpoint[]): void;
  /** Live points while a handle is being dragged, or null once the drag ends. */
  onPreview?(points: readonly Turnpoint[] | null): void;
  /** The selected turnpoint's forecast: the point card there. */
  onForecast(index: number): void;
  onGlide?(from: Turnpoint, to: Turnpoint): void;
  /** Add mode met the most turnpoints a route holds. */
  onFull(): void;
  /** A finger tapped the open map: the route keeps the tap, and a point card there gives way. */
  onMapTap(): void;
}

type Hit = { kind: 'tp'; index: number } | { kind: 'mid'; index: number; lat: number; lon: number };
type Gesture =
  | { kind: 'drag'; pointerId: number; index: number; startX: number; startY: number; moved: boolean; before: Turnpoint[]; box: { left: number; top: number } }
  | { kind: 'press'; pointerId: number; startX: number; startY: number; timer: ReturnType<typeof setTimeout>; box: { left: number; top: number } };

/** The line and its halo; `fill` the ends and the labels on the white turnpoints; `hazard` the chrome's `--av-hazard`. */
const colours = (theme: MapTheme) => themeOption(theme).darkChrome
  ? { line: '#f8fafc', casing: '#0b1b28', fill: '#0b1b28', hazard: '#ef4444' }
  : { line: '#16324f', casing: '#ffffff', fill: '#16324f', hazard: '#d03a2f' };

/**
 * The route on the map and its direct editing: drag a turnpoint, drag a leg's midpoint to insert one,
 * right-click or long-press the map to append, right-click or double-click a turnpoint to delete it, tap one to
 * select it. `Draw` takes one stroke and replaces the route. Handles win over map gestures under the pointer.
 */
export function createRouteEditor(options: EditorOptions) {
  const { map } = options, container = map.getCanvasContainer(), doc = container.ownerDocument;
  let theme = options.theme;
  let points: Turnpoint[] = [];
  let selectedIndex: number | null = null;
  let cursor: { lat: number; lon: number } | null = null;
  let reading: GeoJSON.Feature[] = [];
  let gesture: Gesture | null = null;
  let consumedUntil = 0;
  let units: DisplayUnits = 'metric';
  let stopDraw: (() => void) | null = null;
  let drawDone: (() => void) | null = null;
  let destroyed = false;
  let faiOverlay: FaiMapOverlay | null = null;
  let frame = 0;
  let rightDown: { x: number; y: number } | null = null;
  let lastPointer = 'mouse';
  let activeBubble: HTMLElement | null = null;
  let bubbleSize: { width: number; height: number } | null = null;
  let viewportSize: { width: number; height: number } | null = null;
  let drawBox: { left: number; top: number } | null = null;
  let aimer: HTMLButtonElement | null = null;
  let aimDone: (() => void) | null = null;

  /** Rotation and pitch as the planner found them; the planner keeps the map north-up and flat to read the route. */
  const rotation = { drag: map.dragRotate.isEnabled(), touch: map.touchZoomRotate.isEnabled(), pitch: map.touchPitch.isEnabled(), keyboard: map.keyboard.isEnabled() };

  /** Shows the supplied points. */
  function setPoints(next: readonly Turnpoint[]): void {
    // A replacement (Undo, history) supersedes the gesture and its index.
    endGesture();
    points = [...next];
    if (selectedIndex !== null && selectedIndex >= points.length) select(null);
    else if (activeBubble) showBubble();
    render();
  }

  const setSource = (id: string, data: () => GeoJSON.FeatureCollection) => (map.getSource(id) as GeoJSONSource | undefined)?.setData(data());

  /** The profile's scrub position on the line, or null. */
  function setCursor(at: { lat: number; lon: number } | null): void {
    if (cursor === at) return;
    cursor = at;
    // Its own one-point source: scrubbing the profile never re-tiles the route.
    setSource(CURSOR_SOURCE, cursorFeatures);
  }

  /**
   * The forecast along the line: stretches (LineStrings with `colour`) drawn over it, and per-leg wind (Points with
   * `toward` degrees and a `label`); empty while the forecast is loading or stale.
   */
  function setReading(features: GeoJSON.Feature[]): void {
    // Repeated pending reads already have an empty source. Avoid another GeoJSON worker update.
    if (!reading.length && !features.length) return;
    reading = features;
    addBarbs();
    if (!moving()) showReading(true);
  }

  const moving = () => gesture?.kind === 'drag' && gesture.moved;

  function addBarbs(): void {
    for (const { properties } of reading) {
      const id = properties?.['barb'] as string | undefined;
      if (id && !map.hasImage(id)) map.addImage(id, barbMark(properties!['kt'] as number, properties!['south'] as boolean), { pixelRatio: 2 });
    }
  }

  /** A moving handle hides the reading, which fits the old line; a cancelled drag brings it back. */
  function showReading(on: boolean): void {
    setSource(READING_SOURCE, () => ({ type: 'FeatureCollection', features: on ? reading : [] }));
  }

  function cursorFeatures(): GeoJSON.FeatureCollection {
    const at = cursor;
    return { type: 'FeatureCollection', features: at ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [at.lon, at.lat] } }] : [] };
  }

  function select(index: number | null): void {
    if (index === selectedIndex) return;
    selectedIndex = index;
    render();
    showBubble();
  }

  /** The selected turnpoint's tools above it on the map. */
  function showBubble(): void {
    activeBubble?.remove();
    activeBubble = null;
    bubbleSize = null;
    if (selectedIndex === null) return;
    const bubble = doc.createElement('div');
    bubble.className = 'route-bubble';
    bubble.setAttribute('role', 'group');
    bubble.setAttribute('aria-label', 'Turnpoint');
    const goal = points.length > 1 && selectedIndex === points.length - 1 ? points[selectedIndex] : null;
    bubble.innerHTML = `<button type="button" data-act="forecast" aria-label="Forecast here" title="Forecast here">${glyphHtml('windgram', { width: 18, height: 18 })}</button>`
      + (options.onGlide ? `<button type="button" data-act="glide" aria-label="Glide leg" title="Glide leg">${glyphHtml('launch', { width: 20, height: 20 })}</button>` : '')
      + (goal ? `<a href="${googleMapsLink(goal).url}" target="_blank" rel="noopener noreferrer" aria-label="Google Maps" title="Google Maps">Maps ${glyphHtml('external', { width: 12, height: 12 })}</a>` : '')
      + (points.length > 2 ? `<button type="button" data-act="delete" aria-label="Delete turnpoint" title="Delete">${glyphHtml('trash', { width: 18, height: 18 })}</button>` : '');
    bubble.addEventListener('pointerdown', event => event.stopPropagation());
    bubble.addEventListener('click', event => {
      event.stopPropagation();
      const act = (event.target as Element).closest('button')?.dataset.act, index = selectedIndex;
      if (index === null) return;
      if (act === 'delete') remove(index);
      else if (act === 'glide') {
        const leg = Math.min(index, points.length - 2);
        options.onGlide?.(points[leg]!, points[leg + 1]!);
      } else if (act === 'forecast') { select(null); options.onForecast(index); }
    });
    container.appendChild(bubble);
    activeBubble = bubble;
    placeBubble();
  }

  function readViewport(): { width: number; height: number } {
    if (viewportSize) return viewportSize;
    const width = container.clientWidth, height = map.getContainer().clientHeight;
    const size = { width, height };
    if (width > 0 && height > 0) viewportSize = size;
    return size;
  }

  function readBubbleSize(): { width: number; height: number } {
    if (bubbleSize) return bubbleSize;
    const width = activeBubble!.offsetWidth, height = activeBubble!.offsetHeight;
    const size = { width, height };
    if (width > 0 || height > 0) bubbleSize = size;
    return size;
  }

  function onResize(): void {
    viewportSize = null;
    drawBox = null;
    if (gesture) {
      const box = container.getBoundingClientRect();
      gesture.box = { left: box.left, top: box.top };
    }
    placeBubble();
  }

  function placeBubble(): void {
    const point = selectedIndex === null ? null : points[selectedIndex];
    if (!activeBubble || !point) return;
    // Leave the map rails and the model picker clear, including above the short phone sheet.
    const at = map.project([point.lon, point.lat]), { width, height } = readViewport();
    const visible = at.x >= 0 && at.x < width && at.y >= 0 && at.y < height;
    if (!visible) {
      if (activeBubble.style.visibility !== 'hidden') activeBubble.style.visibility = 'hidden';
      return;
    }
    const { width: bw, height: bh } = readBubbleSize();
    if (activeBubble.style.visibility !== '') activeBubble.style.visibility = '';
    const margin = Math.min(width / 2, bw / 2 + 62);
    const x = Math.min(width - margin, Math.max(margin, at.x));
    const below = at.y < 62 + bh + 22;
    const y = below ? Math.max(62, at.y + 22) : at.y - 22;
    activeBubble.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, ${below ? '0' : '-100%'})`;
  }

  /** A finger's tap on the open map clears the selection; a tap on a handle, or ending a gesture, is the route's own. */
  function tap(event: MapMouseEvent): void {
    if (lastPointer === 'mouse' || stopDraw || performance.now() < consumedUntil || hitAt(event.point.x, event.point.y, HIT_TOUCH)) return;
    select(null);
    options.onMapTap();
  }

  /** One stroke on the map becomes the route; `done` runs when the stroke ends or is cancelled. */
  function draw(on: boolean, done?: () => void): void {
    stopDraw?.();
    stopDraw = null;
    const finished = drawDone;
    drawDone = null;
    if (!on) { finished?.(); return; }
    if (aimer) aim(false);
    drawDone = done ?? null;
    // One finger (or the mouse) draws; two fingers still pan and zoom, and a second finger landing mid-stroke
    // drops the stroke and hands the map the pinch. The layer only shows the ink: the map keeps its events.
    const layer = doc.createElement('div');
    layer.className = 'route-draw';
    layer.innerHTML = '<svg width="100%" height="100%"><path /></svg>';
    const path = layer.querySelector('path')!, stroke: [number, number][] = [], down = new Set<number>();
    const panning = map.dragPan.isEnabled();
    map.dragPan.disable();
    let active: number | null = null, ink = '';
    drawBox = null;
    const drop = () => { active = null; drawBox = null; stroke.length = 0; path.removeAttribute('d'); };
    // Format only the new sample on each move, even for long strokes.
    function sample(event: PointerEvent): void {
      if (!drawBox) {
        const box = container.getBoundingClientRect();
        drawBox = { left: box.left, top: box.top };
      }
      const x = event.clientX - drawBox.left, y = event.clientY - drawBox.top;
      ink = `${stroke.length ? ink + 'L' : 'M'}${x.toFixed(1)},${y.toFixed(1)}`;
      stroke.push([x, y]);
    }
    function start(event: PointerEvent): void {
      down.add(event.pointerId);
      if (down.size > 1) { drop(); return; }
      if (event.button !== 0) return;
      drawBox = null;
      active = event.pointerId; stroke.length = 0;
      sample(event);
    }
    function move(event: PointerEvent): void {
      if (event.pointerId !== active) return;
      sample(event);
      path.setAttribute('d', ink);
    }
    function end(event: PointerEvent): void {
      down.delete(event.pointerId);
      if (event.pointerId !== active) return;
      if (event.type === 'pointercancel') { drop(); return; }
      active = null;
      drawBox = null;
      // A long scribble simplifies harder until it fits, keeping both ends.
      let tolerance = DRAW_TOLERANCE_PX, kept = simplify(stroke, tolerance);
      for (let tries = 0; kept.length > MAX_TURNPOINTS && tries < 20; tries++) kept = simplify(stroke, tolerance *= 1.5);
      kept = kept.length > MAX_TURNPOINTS ? [...kept.slice(0, MAX_TURNPOINTS - 1), kept.at(-1)!] : kept;
      const extent = stroke.length ? Math.hypot(stroke.at(-1)![0] - stroke[0]![0], stroke.at(-1)![1] - stroke[0]![1]) : 0;
      path.removeAttribute('d');
      // A tap or a short scribble keeps the mode; a stroke draws the route and ends it.
      if (kept.length < 2 || (extent < DRAW_MIN_PX && kept.length <= 2)) return;
      options.onEdit(kept.map(unproject));
      consumedUntil = performance.now() + 400;
      draw(false);
    }
    container.addEventListener('pointerdown', start, true);
    doc.addEventListener('pointermove', move, true);
    doc.addEventListener('pointerup', end, true);
    doc.addEventListener('pointercancel', end, true);
    container.appendChild(layer);
    container.style.cursor = 'crosshair';
    stopDraw = () => {
      drawBox = null;
      container.removeEventListener('pointerdown', start, true);
      doc.removeEventListener('pointermove', move, true);
      doc.removeEventListener('pointerup', end, true);
      doc.removeEventListener('pointercancel', end, true);
      layer.remove();
      container.style.cursor = '';
      if (panning) map.dragPan.enable();
    };
  }

  /**
   * Add mode: a fixed aim over the map. The map pans under it; a tap on the aim appends a turnpoint there and the mode
   * stays for the next. `done` runs when the mode ends.
   */
  function aim(on: boolean, done?: () => void): void {
    aimer?.remove();
    aimer = null;
    const finished = aimDone;
    aimDone = null;
    if (!on) { finished?.(); return; }
    if (stopDraw) draw(false);
    aimDone = done ?? null;
    const button = doc.createElement('button');
    button.type = 'button';
    button.className = 'route-aim';
    button.setAttribute('aria-label', 'Add a turnpoint here');
    button.title = 'Add a turnpoint here';
    button.innerHTML = glyphHtml('aim', { width: 44, height: 44 });
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (points.length >= MAX_TURNPOINTS) { options.onFull(); return; }
      const box = button.getBoundingClientRect(), at = local({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
      // A second tap without moving the map would stack a turnpoint on the last.
      const last = points.at(-1), lastAt = last && map.project([last.lon, last.lat]);
      if (lastAt && Math.hypot(lastAt.x - at.x, lastAt.y - at.y) < HIT_TOUCH) return;
      append(unproject([at.x, at.y]));
    });
    container.appendChild(button);
    aimer = button;
  }

  /** Cancels a drag (restoring the point), a long-press or a stroke; false when none was in progress. */
  function cancel(): boolean {
    if (gesture) {
      const active = gesture;
      endGesture();
      if (active.kind === 'drag') { points = active.before; render(); showReading(true); }
      return true;
    }
    if (stopDraw) { draw(false); return true; }
    if (aimer) { aim(false); return true; }
    return false;
  }

  function update(view: ChannelView): void {
    if (!sameDisplayUnits(view.units, units)) { units = view.units; render(); }
    const nextTheme = effectiveMapTheme(view.theme, view.satelliteActive);
    if (nextTheme === theme) return;
    theme = nextTheme;
    // The colours live in `install`: a new theme draws the route again.
    if (map.getSource(SOURCE)) { uninstall(); install(); }
  }

  function listenMap<K extends keyof MapEventType>(event: K, handler: (event: MapEventType[K]) => void) {
    map.on(event, handler);
    return () => map.off(event, handler);
  }

  function destroy(): void {
    destroyed = true;
    while (cancel()) { /* a gesture, then a stroke or the aim */ }
    map.off('style.load', install);
    cancelAnimationFrame(frame);
    container.removeEventListener('pointerdown', down, true);
    container.removeEventListener('mousedown', rightPress, true);
    for (const off of removeMapListeners) off();
    activeBubble?.remove();
    activeBubble = null;
    bubbleSize = null;
    viewportSize = null;
    aimer?.remove();
    container.style.cursor = '';
    const { drag, touch, pitch, keyboard } = rotation;
    if (drag) map.dragRotate.enable();
    if (touch) map.touchZoomRotate.enableRotation();
    if (pitch) map.touchPitch.enable();
    if (keyboard) map.keyboard.enableRotation();
    try { uninstall(); } catch { /* the style is already gone */ }
  }

  function uninstall(): void {
    faiOverlay?.remove(map);
    for (const id of [...LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [SOURCE, CURSOR_SOURCE, READING_SOURCE]) if (map.getSource(id)) map.removeSource(id);
    for (const id of map.listImages()) if (id.startsWith('av-route-')) map.removeImage(id);
  }

  /** Registers the lazy-loaded FAI overlay controller and installs sectors/closing rings beneath the track. */
  function setFai(overlay: FaiMapOverlay): void {
    faiOverlay = overlay;
    if (!destroyed && map.getLayer(CASING)) overlay.install(map, themeOption(theme).darkChrome, CASING, points);
  }

  function install(): void {
    if (destroyed || map.getSource(SOURCE)) return;
    // The style can accept layers while a finer terrain tile is still loading.
    if (!map.getLayersOrder().length) { map.once('style.load', install); return; }
    const c = colours(theme), finger = matchMedia(COARSE_MEDIA).matches;
    map.addSource(SOURCE, { type: 'geojson', data: features() });
    map.addSource(READING_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: moving() ? [] : reading } });
    const addImg = (id: string, make: () => ImageData) => { if (!map.hasImage(id)) map.addImage(id, make(), { pixelRatio: 2 }); };
    addImg(CHEVRON, () => chevron(c.line));
    addImg(WIND_ARROW, () => windArrow(c.line, c.casing));
    addImg(START, startMark);
    addImg(GOAL, goalMark);
    addBarbs();
    const line: FilterSpecification = ['==', ['geometry-type'], 'LineString'], route: FilterSpecification = ['==', ['get', 'kind'], 'route'];
    const roundLine = { 'line-cap': 'round', 'line-join': 'round' } as const, buttLine = { 'line-cap': 'butt', 'line-join': 'round' } as const;
    const free = { 'icon-allow-overlap': true, 'icon-ignore-placement': true } as const;
    // Thicker on a phone, to read in sunlight and take a finger.
    map.addLayer({ id: CASING, type: 'line', source: SOURCE, filter: route, layout: roundLine, paint: { 'line-color': c.casing, 'line-width': finger ? 9 : 7, 'line-opacity': 0.9 } });
    faiOverlay?.install(map, themeOption(theme).darkChrome, CASING, points);
    map.addLayer({ id: LINE, type: 'line', source: SOURCE, filter: route, layout: roundLine, paint: { 'line-color': c.line, 'line-width': finger ? 4 : 3 } });
    // The climb colours solid; no lift and hazards dashed over them, so they read apart without their colour.
    const width = finger ? 4 : 3;
    map.addLayer({ id: READING, type: 'line', source: READING_SOURCE, filter: ['all', line, ['!', ['get', 'dash']]], layout: buttLine, paint: { 'line-color': ['get', 'colour'], 'line-width': width } });
    map.addLayer({ id: READING_DASH, type: 'line', source: READING_SOURCE, filter: ['all', line, ['get', 'dash']], layout: buttLine, paint: { 'line-color': ['case', ['has', 'over'], c.hazard, ['get', 'colour']], 'line-width': ['case', ['has', 'over'], width + 2, width], 'line-dasharray': [1.6, 1.1] } });
    // Beside each leg on the side its length label leaves free, clear of its chevrons and handles.
    map.addLayer({ id: WIND, type: 'symbol', source: READING_SOURCE, filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'barb']]], layout: {
      ...free, 'icon-image': WIND_ARROW, 'icon-rotate': ['get', 'toward'], 'icon-rotation-alignment': 'map',
      'icon-offset': ['get', 'iconOffset'], 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12,
      'text-anchor': ['get', 'textAnchor'], 'text-offset': ['get', 'textOffset'], 'text-allow-overlap': true, 'text-ignore-placement': true
    }, paint: { 'text-color': c.line, 'text-halo-color': c.casing, 'text-halo-width': 1.5 } });
    // Barbs at the samples along the line, in the Windgram's speed colours; they thin as they crowd.
    map.addLayer({ id: BARBS, type: 'symbol', source: READING_SOURCE, filter: ['has', 'barb'], layout: {
      'icon-image': ['get', 'barb'], 'icon-rotate': ['get', 'from'], 'icon-rotation-alignment': 'map', 'icon-padding': 4
    } }, WIND);
    map.addLayer({ id: ARROWS, type: 'symbol', source: SOURCE, filter: route, layout: { ...free, 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': CHEVRON, 'icon-rotation-alignment': 'map' } });
    // Each leg's length along it, small and above the line; it gives way where legs crowd.
    map.addLayer({ id: LEG, type: 'symbol', source: SOURCE, filter: ['==', ['get', 'kind'], 'leg'], layout: {
      'symbol-placement': 'line-center', 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': finger ? 12 : 11,
      'text-offset': [0, -1.1], 'text-padding': 4
    }, paint: { 'text-color': c.line, 'text-halo-color': c.casing, 'text-halo-width': 1.5 } });
    map.addLayer({ id: MID, type: 'circle', source: SOURCE, filter: ['==', ['get', 'kind'], 'mid'], paint: { 'circle-radius': 5, 'circle-color': '#ffffff', 'circle-opacity': 0.75, 'circle-stroke-width': 1.5, 'circle-stroke-color': c.line } });
    const ends: ExpressionSpecification = ['!=', ['get', 'role'], 'tp'];
    map.addLayer({ id: TP, type: 'circle', source: SOURCE, filter: ['==', ['get', 'kind'], 'tp'], paint: {
      'circle-radius': finger ? 13 : 11, 'circle-color': ['case', ['any', ['get', 'selected'], ends], c.fill, '#ffffff'],
      'circle-stroke-width': ['case', ['get', 'selected'], 4, 2.5], 'circle-stroke-color': ['case', ['get', 'selected'], SELECTED, c.line]
    } });
    map.addLayer({ id: LABEL, type: 'symbol', source: SOURCE, filter: ['==', ['get', 'kind'], 'tp'], layout: {
      ...free, 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': finger ? 15 : 13, 'text-allow-overlap': true, 'text-ignore-placement': true,
      'icon-image': ['match', ['get', 'role'], 'start', START, 'goal', GOAL, '']
    }, paint: { 'text-color': ['case', ['get', 'selected'], '#ffffff', c.fill] } });
    map.addSource(CURSOR_SOURCE, { type: 'geojson', data: cursorFeatures() });
    map.addLayer({ id: CURSOR, type: 'circle', source: CURSOR_SOURCE, paint: { 'circle-radius': 6, 'circle-color': SELECTED, 'circle-stroke-width': 2, 'circle-stroke-color': c.line } });
  }

  function features(): GeoJSON.FeatureCollection {
    const pts = points, line = unwrapped(pts).map(p => [p.lon, p.lat]), features: GeoJSON.Feature[] = [];
    if (pts.length >= 2) features.push({ type: 'Feature', properties: { kind: 'route' }, geometry: { type: 'LineString', coordinates: line } });
    const along = cumulativeM(pts);
    for (let i = 0; i + 1 < pts.length; i++) {
      features.push({ type: 'Feature', properties: { kind: 'leg', label: distanceText(along[i + 1]! - along[i]!, units) }, geometry: { type: 'LineString', coordinates: line.slice(i, i + 2) } });
    }
    for (const mid of mids()) features.push({ type: 'Feature', properties: { kind: 'mid' }, geometry: { type: 'Point', coordinates: [mid.lon, mid.lat] } });
    // Start and goal wear their own marks; turnpoints between them their number.
    const role = (i: number) => i === 0 ? 'start' : i === pts.length - 1 ? 'goal' : 'tp';
    pts.forEach((p, i) => features.push({ type: 'Feature', properties: { kind: 'tp', role: role(i), label: role(i) === 'tp' ? String(i) : '', selected: i === selectedIndex }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }));
    return { type: 'FeatureCollection', features };
  }

  /** Repaints on the next frame; drags call it per pointer move. */
  function render(): void {
    if (frame) return;
    frame = requestAnimationFrame(() => {
      frame = 0;
      faiOverlay?.update(map, points);
      if (moving()) options.onPreview?.([...points]);
      setSource(SOURCE, features);
      placeBubble();
    });
  }

  /** The handle under a container point, turnpoints first. */
  function hitAt(x: number, y: number, radius: number): Hit | null {
    let best: Hit | null = null, bestD = radius;
    points.forEach((p, i) => {
      const at = map.project([p.lon, p.lat]), d = Math.hypot(at.x - x, at.y - y);
      if (d <= bestD) { best = { kind: 'tp', index: i }; bestD = d; }
    });
    if (best) return best;
    for (const mid of mids()) {
      const at = map.project([mid.lon, mid.lat]), d = Math.hypot(at.x - x, at.y - y);
      if (d <= bestD) { best = { kind: 'mid', ...mid }; bestD = d; }
    }
    return best;
  }

  /** Insert handles bisect the drawn Mercator line, in the camera's copy of the world. */
  function mids() {
    const pts = points, minLeg = lastPointer === 'mouse' ? MID_MIN_MOUSE : MID_MIN_TOUCH;
    if (pts.length >= MAX_TURNPOINTS) return [];
    const center = map.getCenter().lng;
    return pts.slice(1).flatMap((to, i) => {
      const from = pts[i]!, start = lonNear(from.lon, center), end = lonNear(to.lon, start);
      const a = map.project([start, from.lat]), b = map.project([end, to.lat]);
      return Math.hypot(a.x - b.x, a.y - b.y) < minLeg ? [] : [
        { index: i, lat: invMercY((mercY(from.lat) + mercY(to.lat)) / 2), lon: (start + end) / 2 }
      ];
    });
  }

  function local(event: { clientX: number; clientY: number }) {
    const box = container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  function down(event: PointerEvent): void {
    // The aim and the toolbar are buttons: a press on them is never a handle drag or a long press.
    if (event.target instanceof Node && (aimer?.contains(event.target) || activeBubble?.contains(event.target))) return;
    const mouse = (lastPointer = event.pointerType) === 'mouse';
    // A pen barrel's right button sets this again from its mousedown, which follows.
    if (!mouse) rightDown = null;
    if (stopDraw) return;
    if (gesture) { cancel(); return; } // A second finger: the map's pinch wins.
    if (event.button !== 0) return;
    const rect = container.getBoundingClientRect();
    const box = { left: rect.left, top: rect.top };
    const at = { x: event.clientX - box.left, y: event.clientY - box.top }, hit = hitAt(at.x, at.y, mouse ? HIT_MOUSE : HIT_TOUCH);
    if (!hit) {
      if (!mouse) startPress(event, at, box);
      return;
    }
    event.stopPropagation();
    options.onPickup();
    const before = [...points];
    let index = hit.index;
    if (hit.kind === 'mid') {
      index += 1;
      points.splice(index, 0, { lat: hit.lat, lon: lonNear(hit.lon, 0) });
      showReading(false);
    }
    lockMap(true);
    container.style.cursor = 'grabbing';
    gesture = { kind: 'drag', pointerId: event.pointerId, index, startX: at.x, startY: at.y, moved: hit.kind === 'mid', before, box };
    listen(true);
    render();
  }

  function startPress(event: PointerEvent, at: { x: number; y: number }, box: { left: number; top: number }): void {
    const timer = setTimeout(() => {
      if (gesture?.kind !== 'press') return;
      const { startX, startY } = gesture;
      endGesture();
      if (points.length >= MAX_TURNPOINTS) return;
      consumedUntil = performance.now() + 800;
      append(unproject([startX, startY]));
    }, LONG_PRESS_MS);
    gesture = { kind: 'press', pointerId: event.pointerId, startX: at.x, startY: at.y, timer, box };
    listen(true, true);
  }

  function move(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const at = { x: event.clientX - gesture.box.left, y: event.clientY - gesture.box.top };
    if (gesture.kind === 'press') {
      if (Math.hypot(at.x - gesture.startX, at.y - gesture.startY) > SLOP_PX) endGesture();
      return;
    }
    if (!gesture.moved && Math.hypot(at.x - gesture.startX, at.y - gesture.startY) <= SLOP_PX / 2) return;
    if (!gesture.moved) showReading(false);
    gesture.moved = true;
    event.preventDefault();
    points[gesture.index] = unproject([at.x, at.y]);
    render();
  }

  function up(event: PointerEvent): void {
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const active = gesture;
    endGesture();
    if (active.kind !== 'drag') return;
    consumedUntil = performance.now() + 400;
    if (!active.moved) { select(active.index === selectedIndex ? null : active.index); return; }
    points[active.index] = snapped(points[active.index]!);
    options.onEdit([...points]);
  }

  function cancelPress(): void {
    if (gesture?.kind === 'press') endGesture();
  }

  function endGesture(): void {
    if (!gesture) return;
    if (gesture.kind === 'press') clearTimeout(gesture.timer);
    else { lockMap(false); options.onPreview?.(null); }
    gesture = null;
    listen(false);
    container.style.cursor = '';
  }

  /** Window listeners for a gesture; a press stays passive so it never holds up the map's pan. */
  function listen(on: boolean, passive = false): void {
    const win = doc.defaultView;
    if (!win) return;
    const op = on ? 'addEventListener' : 'removeEventListener';
    win[op]('pointermove', move as EventListener, on ? { passive } : undefined);
    win[op]('pointerup', up as EventListener);
    win[op]('pointercancel', cancelGesture as EventListener);
  }

  function cancelGesture(event: PointerEvent): void {
    if (event.pointerId === gesture?.pointerId) cancel();
  }

  /** While a handle moves, one finger or the mouse drags it and the map stays still. */
  function lockMap(lock: boolean): void {
    const { dragPan, touchZoomRotate } = map;
    for (const handler of [dragPan, touchZoomRotate]) if (lock) handler.disable(); else handler.enable();
  }

  function unproject([x, y]: readonly [number, number]): Turnpoint {
    const { lat, lng } = map.unproject([x, y]).wrap();
    return { lat, lon: lng };
  }

  function append(point: Turnpoint): void {
    options.onEdit([...points, snapped(point)]);
  }

  function snapped(point: Turnpoint): Turnpoint {
    const site = options.snap(point, map.getZoom());
    return site ? {
      lat: site.lat, lon: site.lon,
      ...(site.name ? { name: site.name } : {}),
      ...(site.altitude !== undefined && Number.isFinite(site.altitude) ? { launchAltM: site.altitude } : {})
    } : { lat: point.lat, lon: point.lon };
  }

  function rightPress(event: MouseEvent): void {
    if (event.button === 2) rightDown = local(event);
  }

  /** Right-click: delete the turnpoint under the pointer, else append; a right-drag rotated the map instead. */
  function context(event: MapMouseEvent): void {
    const start = rightDown;
    rightDown = null;
    event.originalEvent.preventDefault();
    // A finger's or pen's long press fires contextmenu too, with no right button down; the press timer owns that gesture.
    if ((!start && lastPointer !== 'mouse') || stopDraw || (start && Math.hypot(start.x - event.point.x, start.y - event.point.y) > SLOP_PX)) return;
    event.preventDefault();
    const hit = hitAt(event.point.x, event.point.y, HIT_MOUSE);
    if (hit?.kind === 'tp') { remove(hit.index); return; }
    if (points.length >= MAX_TURNPOINTS) return;
    const at = event.lngLat.wrap();
    append({ lat: at.lat, lon: at.lng });
  }

  function double(event: MapMouseEvent): void {
    const hit = hitAt(event.point.x, event.point.y, lastPointer === 'mouse' ? HIT_MOUSE : HIT_TOUCH);
    if (!hit) return;
    event.preventDefault();
    // A finger's double tap zooms nothing here and deletes nothing: touch deletes through the bubble.
    if (hit.kind === 'tp' && lastPointer === 'mouse') remove(hit.index);
  }

  /** Deletes turnpoint `index`, keeping at least two. */
  function remove(index: number): void {
    if (points.length <= 2) return;
    select(null);
    options.onEdit(points.filter((_, i) => i !== index));
  }

  function hover(event: MapMouseEvent): void {
    if (gesture || stopDraw) return;
    const hit = hitAt(event.point.x, event.point.y, HIT_MOUSE);
    container.style.cursor = hit ? (hit.kind === 'tp' ? 'grab' : 'copy') : '';
  }

  map.dragRotate.disable(); map.touchZoomRotate.disableRotation(); map.touchPitch.disable(); map.keyboard.disableRotation();
  container.addEventListener('pointerdown', down, true);
  container.addEventListener('mousedown', rightPress, true);
  const removeMapListeners = [
    listenMap('contextmenu', context), listenMap('dblclick', double), listenMap('movestart', cancelPress),
    listenMap('mousemove', hover), listenMap('zoomend', render), listenMap('move', placeBubble),
    listenMap('resize', onResize), listenMap('click', tap)
  ];
  // The route reads north-up and flat; rotation stays off while planning.
  if (map.getBearing() !== 0 || map.getPitch() !== 0) map.easeTo({ bearing: 0, pitch: 0 });
  install();
  return { get selected() { return selectedIndex; }, setPoints, setCursor, setReading, setFai, select, draw, aim, cancel, update, destroy, remove };
}

/** How far a leg's wind mark sits off the line, px: the arrow, then its figure beyond it. */
const WIND_OFF_PX = 22, WIND_TEXT_PX = 36, TEXT_EM = 12;

/**
 * Where a leg's wind mark sits: on the screen-lower side of the leg (the side its length label doesn't take), as the
 * symbol layer's properties. The arrow's offset is given in its own rotated frame, as MapLibre applies it.
 */
export function windMarkPlacement(a: Turnpoint, b: Turnpoint, towardDeg: number): { toward: number; iconOffset: [number, number]; textOffset: [number, number]; textAnchor: string } {
  // North-up map: east is +x and north is −y on screen, near enough over one leg.
  let dx = (lonNear(b.lon, a.lon) - a.lon) * Math.cos((a.lat + b.lat) / 2 * Math.PI / 180), dy = a.lat - b.lat;
  const length = Math.hypot(dx, dy) || 1;
  dx /= length; dy /= length;
  let nx = -dy, ny = dx;
  if (ny < -1e-6 || (Math.abs(ny) <= 1e-6 && nx < 0)) { nx = -nx; ny = -ny; }
  const t = towardDeg * Math.PI / 180, sx = nx * WIND_OFF_PX, sy = ny * WIND_OFF_PX;
  const round = (v: number) => Math.round(v * 100) / 100;
  return {
    toward: towardDeg,
    iconOffset: [round(sx * Math.cos(t) + sy * Math.sin(t)), round(-sx * Math.sin(t) + sy * Math.cos(t))],
    textOffset: [round(nx * WIND_TEXT_PX / TEXT_EM), round(ny * WIND_TEXT_PX / TEXT_EM)],
    textAnchor: nx > 0.6 ? 'left' : nx < -0.6 ? 'right' : 'top'
  };
}

/** The selected turnpoint's ring and the profile's cursor. */
const SELECTED = '#ffb020';

/** The start mark: a white play triangle, drawn at 2× to fill a dark turnpoint. */
function startMark(): ImageData {
  // As big as the goal's flag, nudged right of centre so it sits optically centred.
  const context = iconContext(52);
  context.fillStyle = '#ffffff'; context.strokeStyle = '#ffffff'; context.lineWidth = 3;
  context.beginPath(); context.moveTo(18, 13); context.lineTo(40, 26); context.lineTo(18, 39); context.closePath(); context.fill(); context.stroke();
  return context.getImageData(0, 0, 52, 52);
}

/** The goal mark: a chequered flag waving from its pole, drawn at 2× to fill a dark turnpoint. */
function goalMark(): ImageData {
  const context = iconContext(52), cols = 5, rows = 4, cell = 5.6, left = 15, top = 13;
  // Each column of the banner rides a wave; the pole stands at its left.
  const wave = (col: number) => Math.sin(col / cols * Math.PI * 1.6) * 2.2;
  const quad = (col: number, row: number) => {
    const x0 = left + col * cell, x1 = x0 + cell, y0 = top + row * cell;
    context.beginPath(); context.moveTo(x0, y0 + wave(col)); context.lineTo(x1, y0 + wave(col + 1));
    context.lineTo(x1, y0 + cell + wave(col + 1)); context.lineTo(x0, y0 + cell + wave(col)); context.closePath();
  };
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) { quad(col, row); context.fillStyle = (row + col) % 2 ? '#0b1b28' : '#ffffff'; context.fill(); }
  // The banner's edge in white, so its dark squares hold against the dark turnpoint.
  context.beginPath();
  for (let col = 0; col <= cols; col++) context.lineTo(left + col * cell, top + wave(col));
  for (let col = cols; col >= 0; col--) context.lineTo(left + col * cell, top + rows * cell + wave(col));
  context.closePath(); context.strokeStyle = '#ffffff'; context.lineWidth = 1.6; context.stroke();
  context.lineWidth = 3; context.beginPath(); context.moveTo(13.5, 10); context.lineTo(13.5, 42); context.stroke();
  return context.getImageData(0, 0, 52, 52);
}

/** A `size` square 2D context for a map icon. */
function iconContext(size: number) {
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
  const context = canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
  context.lineCap = context.lineJoin = 'round';
  return context;
}

/** A wind arrow, shaft and head, pointing up (rotated to where the wind blows), drawn at 2× in `colour` on a `halo`. */
function windArrow(colour: string, halo: string): ImageData {
  const context = iconContext(40);
  const draw = () => { context.beginPath(); context.moveTo(20, 36); context.lineTo(20, 8); context.moveTo(11, 17); context.lineTo(20, 6); context.lineTo(29, 17); context.stroke(); };
  context.lineWidth = 8; context.strokeStyle = halo; draw();
  context.lineWidth = 3.6; context.strokeStyle = colour; draw();
  return context.getImageData(0, 0, 40, 40);
}

/** The image id of a map barb for `speedKt` (the Windgram's 5 kt steps) in the southern (`s`) or northern hemisphere. */
export const barbImage = (speedKt: number, south: boolean): string => `av-route-barb-${speedKt}-${south ? 's' : 'n'}`;

/** A wind barb with its station at the centre and its staff up (rotated to where the wind comes from), at 2×, in its speed colour on a dark halo. */
function barbMark(speedKt: number, south: boolean): ImageData {
  const size = 88, context = iconContext(size), shape = barbGeometry(speedKt, 0, 34, south);
  const paths = [shape.staff, ...shape.flags].filter(Boolean).map(d => new Path2D(d));
  context.translate(size / 2, size / 2);
  const draw = (width: number, colour: string) => {
    context.lineWidth = width; context.strokeStyle = colour; context.fillStyle = colour;
    for (const path of paths) context.stroke(path);
    shape.flags.forEach((d, i) => { if (d.endsWith('Z')) context.fill(paths[i + 1]!); });
  };
  context.scale(1.25, 1.25);
  draw(5.5, '#0b1b28'); draw(2.6, windBarbSpeedColor(speedKt));
  context.beginPath(); context.arc(0, 0, 2.6, 0, Math.PI * 2); context.fillStyle = '#0b1b28'; context.fill();
  return context.getImageData(0, 0, size, size);
}

/** The line's direction chevron, drawn at 2× in `colour`. */
function chevron(colour: string): ImageData {
  const size = 24, context = iconContext(size);
  context.strokeStyle = colour; context.lineWidth = 3.2;
  context.beginPath(); context.moveTo(8, 6); context.lineTo(15, 12); context.lineTo(8, 18); context.stroke();
  return context.getImageData(0, 0, size, size);
}
