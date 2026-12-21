import type { ExpressionSpecification, FilterSpecification, GeoJSONSource, Map, MapMouseEvent } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { COARSE_MEDIA } from '../../platform/layout';
import { glyphHtml } from '../../ui/glyphs';
import { themeOption, type MapTheme } from '../../themes/registry';
import type { UnitSystem } from '@av/client';
import { barbGeometry } from '@av/windgram/wind-barb';
import { windBarbSpeedColor } from '@av/contracts/units';
import { invMercY, lonNear, mercY } from '../map/mercator';
import { googleMapsLink } from '../point/elsewhere';
import { cumulativeM, distanceText, MAX_TURNPOINTS, simplify, unwrapped, type Turnpoint } from './route-model';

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
  /** A finished edit: the whole new route. */
  onEdit(points: Turnpoint[]): void;
  /** A tap selected a turnpoint, or cleared the selection. */
  onSelect(index: number | null): void;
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
  | { kind: 'drag'; pointerId: number; index: number; startX: number; startY: number; moved: boolean; inserted: boolean; before: Turnpoint[] }
  | { kind: 'press'; pointerId: number; startX: number; startY: number; timer: ReturnType<typeof setTimeout> };

/** The line and its halo; `fill` the ends and the labels on the white turnpoints; `hazard` the chrome's `--av-hazard`. */
const colours = (theme: MapTheme) => themeOption(theme).darkChrome
  ? { line: '#f8fafc', casing: '#0b1b28', fill: '#0b1b28', hazard: '#ef4444' }
  : { line: '#16324f', casing: '#ffffff', fill: '#16324f', hazard: '#d03a2f' };

/**
 * The route on the map and its direct editing: drag a turnpoint, drag a leg's midpoint to insert one,
 * right-click or long-press the map to append, right-click or double-click a turnpoint to delete it, tap one to
 * select it. `Draw` takes one stroke and replaces the route. Handles win over map gestures under the pointer.
 */
export class RouteEditor implements MapChannel {
  private points: Turnpoint[] = [];
  private readOnly = false;
  private selectedIndex: number | null = null;
  private cursor: { lat: number; lon: number } | null = null;
  private reading: GeoJSON.Feature[] = [];
  private gesture: Gesture | null = null;
  private consumedUntil = 0;
  private theme: MapTheme;
  private units: UnitSystem = 'metric';
  private stopDraw: (() => void) | null = null;
  private drawDone: (() => void) | null = null;
  private destroyed = false;
  private frame = 0;
  private rightDown: { x: number; y: number } | null = null;
  private lastPointer = 'mouse';
  private bubble: HTMLElement | null = null;
  private aimer: HTMLButtonElement | null = null;
  private aimDone: (() => void) | null = null;
  private readonly container: HTMLElement;
  /** Rotation and pitch as the planner found them; the planner keeps the map north-up and flat to read the route. */
  private readonly rotation: { drag: boolean; touch: boolean; pitch: boolean; keyboard: boolean };

  constructor(private readonly options: EditorOptions) {
    this.theme = options.theme;
    const { map } = options;
    this.container = map.getCanvasContainer();
    this.rotation = { drag: map.dragRotate.isEnabled(), touch: map.touchZoomRotate.isEnabled(), pitch: map.touchPitch.isEnabled(), keyboard: map.keyboard.isEnabled() };
    map.dragRotate.disable(); map.touchZoomRotate.disableRotation(); map.touchPitch.disable(); map.keyboard.disableRotation();
    this.container.addEventListener('pointerdown', this.down, true);
    this.container.addEventListener('mousedown', this.rightPress, true);
    map.on('contextmenu', this.context);
    map.on('dblclick', this.double);
    map.on('movestart', this.cancelPress);
    map.on('mousemove', this.hover);
    map.on('zoomend', this.repaint);
    map.on('move', this.placeBubble);
    map.on('click', this.tap);
    // The route reads north-up and flat; rotation stays off while planning.
    if (map.getBearing() !== 0 || map.getPitch() !== 0) map.easeTo({ bearing: 0, pitch: 0 });
    this.install();
  }

  /** Shows `points`; ends a drag in progress. */
  setPoints(points: readonly Turnpoint[], readOnly = false): void {
    this.readOnly = readOnly;
    this.points = [...points];
    if (this.selectedIndex !== null && this.selectedIndex >= this.points.length) this.select(null);
    else if (this.bubble) this.showBubble();
    this.render();
  }

  /** The profile's scrub position on the line, or null. */
  setCursor(at: { lat: number; lon: number } | null): void {
    this.cursor = at;
    // Its own one-point source: scrubbing the profile never re-tiles the route.
    (this.options.map.getSource(CURSOR_SOURCE) as GeoJSONSource | undefined)?.setData(this.cursorFeatures());
  }

  /**
   * The forecast along the line: stretches (LineStrings with `colour`) drawn over it, and per-leg wind (Points with
   * `toward` degrees and a `label`); empty while the forecast is loading or stale.
   */
  setReading(features: GeoJSON.Feature[]): void {
    this.reading = features;
    this.addBarbs();
    this.showReading(true);
  }

  private addBarbs(): void {
    const { map } = this.options;
    for (const { properties } of this.reading) {
      const id = properties?.['barb'] as string | undefined;
      if (id && !map.hasImage(id)) map.addImage(id, barbMark(properties!['kt'] as number, properties!['south'] as boolean), { pixelRatio: 2 });
    }
  }

  /** A moving handle hides the reading, which fits the old line; a cancelled drag brings it back. */
  private showReading(on: boolean): void {
    (this.options.map.getSource(READING_SOURCE) as GeoJSONSource | undefined)?.setData({ type: 'FeatureCollection', features: on ? this.reading : [] });
  }

  private cursorFeatures(): GeoJSON.FeatureCollection {
    const at = this.cursor;
    return { type: 'FeatureCollection', features: at ? [{ type: 'Feature', properties: {}, geometry: { type: 'Point', coordinates: [at.lon, at.lat] } }] : [] };
  }

  select(index: number | null): void {
    if (index === this.selectedIndex) return;
    this.selectedIndex = index;
    this.render();
    this.showBubble();
    this.options.onSelect(index);
  }

  /** The selected turnpoint's tools above it on the map. */
  private showBubble(): void {
    this.bubble?.remove();
    this.bubble = null;
    if (this.selectedIndex === null) return;
    const doc = this.container.ownerDocument, bubble = doc.createElement('div');
    bubble.className = 'route-bubble';
    bubble.setAttribute('role', 'group');
    bubble.setAttribute('aria-label', 'Turnpoint');
    const goal = this.points.length > 1 && this.selectedIndex === this.points.length - 1 ? this.points[this.selectedIndex] : null;
    bubble.innerHTML = `<button type="button" data-act="forecast" aria-label="Forecast here" title="Forecast here">${glyphHtml('windgram', { width: 18, height: 18 })}</button>`
      + (this.options.onGlide ? `<button type="button" data-act="glide" aria-label="Glide leg" title="Glide leg">${glyphHtml('launch', { width: 20, height: 20 })}</button>` : '')
      + (goal ? `<a href="${googleMapsLink(goal).url}" target="_blank" rel="noopener noreferrer" aria-label="Google Maps" title="Google Maps">Maps ${glyphHtml('external', { width: 12, height: 12 })}</a>` : '')
      + (this.points.length > 2 ? `<button type="button" data-act="delete" aria-label="Delete turnpoint" title="Delete">${glyphHtml('trash', { width: 18, height: 18 })}</button>` : '');
    bubble.addEventListener('pointerdown', event => event.stopPropagation());
    bubble.addEventListener('click', event => {
      event.stopPropagation();
      const act = (event.target as Element).closest('button')?.dataset.act, index = this.selectedIndex;
      if (index === null) return;
      if (act === 'delete') this.remove(index);
      else if (act === 'glide') {
        const leg = Math.min(index, this.points.length - 2);
        this.options.onGlide?.(this.points[leg]!, this.points[leg + 1]!);
      } else if (act === 'forecast') { this.select(null); this.options.onForecast(index); }
    });
    this.container.appendChild(bubble);
    this.bubble = bubble;
    this.placeBubble();
  }

  private readonly placeBubble = (): void => {
    const point = this.selectedIndex === null ? null : this.points[this.selectedIndex];
    if (!this.bubble || !point) return;
    // Leave the map rails and the model picker clear, including above the short phone sheet.
    const at = this.options.map.project([point.lon, point.lat]), width = this.container.clientWidth;
    const visible = at.x >= 0 && at.x < width && at.y >= 0 && at.y < this.options.map.getContainer().clientHeight;
    this.bubble.style.visibility = visible ? '' : 'hidden';
    if (!visible) return;
    const margin = Math.min(width / 2, this.bubble.offsetWidth / 2 + 62);
    const x = Math.min(width - margin, Math.max(margin, at.x));
    const below = at.y < 62 + this.bubble.offsetHeight + 22;
    const y = below ? Math.max(62, at.y + 22) : at.y - 22;
    this.bubble.style.transform = `translate(${Math.round(x)}px, ${Math.round(y)}px) translate(-50%, ${below ? '0' : '-100%'})`;
  };

  private readonly repaint = (): void => this.render();

  /** A finger's tap on the open map clears the selection; a tap on a handle, or ending a gesture, is the route's own. */
  private readonly tap = (event: MapMouseEvent): void => {
    if (this.lastPointer === 'mouse' || this.isDrawing || performance.now() < this.consumedUntil || this.hitAt(event.point.x, event.point.y, HIT_TOUCH)) return;
    this.select(null);
    this.options.onMapTap();
  };

  /** One stroke on the map becomes the route; `done` runs when the stroke ends or is cancelled. */
  draw(on: boolean, done?: () => void): void {
    this.stopDraw?.();
    this.stopDraw = null;
    const finished = this.drawDone;
    this.drawDone = null;
    if (!on) { finished?.(); return; }
    if (this.aimer) this.aim(false);
    this.drawDone = done ?? null;
    // One finger (or the mouse) draws; two fingers still pan and zoom, and a second finger landing mid-stroke
    // drops the stroke and hands the map the pinch. The layer only shows the ink: the map keeps its events.
    const { map } = this.options, container = this.container, doc = container.ownerDocument, layer = doc.createElement('div');
    layer.className = 'route-draw';
    layer.innerHTML = '<svg width="100%" height="100%"><path /></svg>';
    const path = layer.querySelector('path')!, stroke: [number, number][] = [], down = new Set<number>();
    const panning = map.dragPan.isEnabled();
    map.dragPan.disable();
    let active: number | null = null;
    const drop = () => { active = null; stroke.length = 0; path.removeAttribute('d'); };
    const start = (event: PointerEvent) => {
      down.add(event.pointerId);
      if (down.size > 1) { drop(); return; }
      if (event.button !== 0) return;
      active = event.pointerId; stroke.length = 0;
      const at = this.local(event);
      stroke.push([at.x, at.y]);
    };
    const move = (event: PointerEvent) => {
      if (event.pointerId !== active) return;
      const at = this.local(event);
      stroke.push([at.x, at.y]);
      path.setAttribute('d', `M${stroke.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join('L')}`);
    };
    const end = (event: PointerEvent) => {
      down.delete(event.pointerId);
      if (event.pointerId !== active) return;
      if (event.type === 'pointercancel') { drop(); return; }
      active = null;
      // A long scribble simplifies harder until it fits, keeping both ends.
      let tolerance = DRAW_TOLERANCE_PX, kept = simplify(stroke, tolerance);
      for (let tries = 0; kept.length > MAX_TURNPOINTS && tries < 20; tries++) kept = simplify(stroke, tolerance *= 1.5);
      kept = kept.length > MAX_TURNPOINTS ? [...kept.slice(0, MAX_TURNPOINTS - 1), kept.at(-1)!] : kept;
      const extent = stroke.length ? Math.hypot(stroke.at(-1)![0] - stroke[0]![0], stroke.at(-1)![1] - stroke[0]![1]) : 0;
      path.removeAttribute('d');
      // A tap or a short scribble keeps the mode; a stroke draws the route and ends it.
      if (kept.length < 2 || (extent < DRAW_MIN_PX && kept.length <= 2)) return;
      this.options.onEdit(kept.map(([x, y]) => { const at = map.unproject([x, y]).wrap(); return { lat: at.lat, lon: at.lng }; }));
      this.consumedUntil = performance.now() + 400;
      this.draw(false);
    };
    container.addEventListener('pointerdown', start, true);
    doc.addEventListener('pointermove', move, true);
    doc.addEventListener('pointerup', end, true);
    doc.addEventListener('pointercancel', end, true);
    container.appendChild(layer);
    container.style.cursor = 'crosshair';
    this.stopDraw = () => {
      container.removeEventListener('pointerdown', start, true);
      doc.removeEventListener('pointermove', move, true);
      doc.removeEventListener('pointerup', end, true);
      doc.removeEventListener('pointercancel', end, true);
      layer.remove();
      container.style.cursor = '';
      if (panning) map.dragPan.enable();
    };
  }

  get isDrawing(): boolean { return this.stopDraw !== null; }

  /**
   * Add mode: a fixed aim over the map. The map pans under it; a tap on the aim appends a turnpoint there and the mode
   * stays for the next. `done` runs when the mode ends.
   */
  aim(on: boolean, done?: () => void): void {
    this.aimer?.remove();
    this.aimer = null;
    const finished = this.aimDone;
    this.aimDone = null;
    if (!on) { finished?.(); return; }
    if (this.isDrawing) this.draw(false);
    this.aimDone = done ?? null;
    const doc = this.container.ownerDocument, button = doc.createElement('button');
    button.type = 'button';
    button.className = 'route-aim';
    button.setAttribute('aria-label', 'Add a turnpoint here');
    button.title = 'Add a turnpoint here';
    button.innerHTML = glyphHtml('aim', { width: 44, height: 44 });
    button.addEventListener('pointerdown', event => event.stopPropagation());
    button.addEventListener('click', event => {
      event.stopPropagation();
      if (this.points.length >= MAX_TURNPOINTS) { this.options.onFull(); return; }
      const box = button.getBoundingClientRect(), at = this.local({ clientX: box.left + box.width / 2, clientY: box.top + box.height / 2 });
      // A second tap without moving the map would stack a turnpoint on the last.
      const last = this.points.at(-1), lastAt = last && this.options.map.project([last.lon, last.lat]);
      if (lastAt && Math.hypot(lastAt.x - at.x, lastAt.y - at.y) < HIT_TOUCH) return;
      const ll = this.options.map.unproject([at.x, at.y]).wrap();
      this.options.onEdit([...this.points, this.snapped({ lat: ll.lat, lon: ll.lng })]);
    });
    this.container.appendChild(button);
    this.aimer = button;
  }

  /** Cancels a drag (restoring the point), a long-press or a stroke; false when none was in progress. */
  cancel(): boolean {
    const gesture = this.gesture;
    if (gesture) {
      this.endGesture();
      if (gesture.kind === 'drag') { this.points = gesture.before; this.render(); this.showReading(true); }
      return true;
    }
    if (this.isDrawing) { this.draw(false); return true; }
    if (this.aimer) { this.aim(false); return true; }
    return false;
  }

  update(view: ChannelView): void {
    if (view.units !== this.units) { this.units = view.units as UnitSystem; this.render(); }
    if (view.theme === this.theme) return;
    this.theme = view.theme;
    // The colours live in `install`: a new theme draws the route again.
    if (this.options.map.getSource(SOURCE)) { this.uninstall(); this.install(); }
  }

  clear(): void {}

  destroy(): void {
    const { map } = this.options;
    this.destroyed = true;
    while (this.cancel()) { /* a gesture, then a stroke or the aim */ }
    map.off('style.load', this.install);
    cancelAnimationFrame(this.frame);
    this.container.removeEventListener('pointerdown', this.down, true);
    this.container.removeEventListener('mousedown', this.rightPress, true);
    map.off('contextmenu', this.context); map.off('dblclick', this.double); map.off('movestart', this.cancelPress);
    map.off('mousemove', this.hover); map.off('zoomend', this.repaint); map.off('move', this.placeBubble); map.off('click', this.tap);
    this.bubble?.remove();
    this.aimer?.remove();
    this.container.style.cursor = '';
    const { drag, touch, pitch, keyboard } = this.rotation;
    if (drag) map.dragRotate.enable();
    if (touch) map.touchZoomRotate.enableRotation();
    if (pitch) map.touchPitch.enable();
    if (keyboard) map.keyboard.enableRotation();
    try { this.uninstall(); } catch { /* the style is already gone */ }
  }

  private uninstall(): void {
    const { map } = this.options;
    for (const id of [...LAYERS].reverse()) if (map.getLayer(id)) map.removeLayer(id);
    for (const id of [SOURCE, CURSOR_SOURCE, READING_SOURCE]) if (map.getSource(id)) map.removeSource(id);
    for (const id of map.listImages()) if (id.startsWith('av-route-')) map.removeImage(id);
  }

  private readonly install = (): void => {
    const { map } = this.options;
    if (this.destroyed || map.getSource(SOURCE)) return;
    // The style can accept layers while a finer terrain tile is still loading.
    if (!map.getLayersOrder().length) { map.once('style.load', this.install); return; }
    const c = colours(this.theme), finger = matchMedia(COARSE_MEDIA).matches;
    map.addSource(SOURCE, { type: 'geojson', data: this.features() });
    map.addSource(READING_SOURCE, { type: 'geojson', data: { type: 'FeatureCollection', features: this.reading } });
    if (!map.hasImage(CHEVRON)) map.addImage(CHEVRON, chevron(c.line), { pixelRatio: 2 });
    if (!map.hasImage(WIND_ARROW)) map.addImage(WIND_ARROW, windArrow(c.line, c.casing), { pixelRatio: 2 });
    if (!map.hasImage(START)) map.addImage(START, startMark(), { pixelRatio: 2 });
    if (!map.hasImage(GOAL)) map.addImage(GOAL, goalMark(), { pixelRatio: 2 });
    this.addBarbs();
    const line: FilterSpecification = ['==', ['geometry-type'], 'LineString'], route: FilterSpecification = ['==', ['get', 'kind'], 'route'];
    // Thicker on a phone, to read in sunlight and take a finger.
    map.addLayer({ id: CASING, type: 'line', source: SOURCE, filter: route, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.casing, 'line-width': finger ? 9 : 7, 'line-opacity': 0.9 } });
    map.addLayer({ id: LINE, type: 'line', source: SOURCE, filter: route, layout: { 'line-cap': 'round', 'line-join': 'round' }, paint: { 'line-color': c.line, 'line-width': finger ? 4 : 3 } });
    // The climb colours solid; no lift and hazards dashed over them, so they read apart without their colour.
    const width = finger ? 4 : 3;
    map.addLayer({ id: READING, type: 'line', source: READING_SOURCE, filter: ['all', line, ['!', ['get', 'dash']]], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['get', 'colour'], 'line-width': width } });
    map.addLayer({ id: READING_DASH, type: 'line', source: READING_SOURCE, filter: ['all', line, ['get', 'dash']], layout: { 'line-cap': 'butt', 'line-join': 'round' }, paint: { 'line-color': ['case', ['has', 'over'], c.hazard, ['get', 'colour']], 'line-width': ['case', ['has', 'over'], width + 2, width], 'line-dasharray': [1.6, 1.1] } });
    // Beside each leg on the side its length label leaves free, clear of its chevrons and handles.
    map.addLayer({ id: WIND, type: 'symbol', source: READING_SOURCE, filter: ['all', ['==', ['geometry-type'], 'Point'], ['!', ['has', 'barb']]], layout: {
      'icon-image': WIND_ARROW, 'icon-rotate': ['get', 'toward'], 'icon-rotation-alignment': 'map', 'icon-allow-overlap': true,
      'icon-offset': ['get', 'iconOffset'], 'text-field': ['get', 'label'], 'text-font': ['Noto Sans Regular'], 'text-size': 12,
      'text-anchor': ['get', 'textAnchor'], 'text-offset': ['get', 'textOffset'], 'text-allow-overlap': true, 'icon-ignore-placement': true, 'text-ignore-placement': true
    }, paint: { 'text-color': c.line, 'text-halo-color': c.casing, 'text-halo-width': 1.5 } });
    // Barbs at the samples along the line, in the Windgram's speed colours; they thin as they crowd.
    map.addLayer({ id: BARBS, type: 'symbol', source: READING_SOURCE, filter: ['has', 'barb'], layout: {
      'icon-image': ['get', 'barb'], 'icon-rotate': ['get', 'from'], 'icon-rotation-alignment': 'map', 'icon-padding': 4
    } }, WIND);
    map.addLayer({ id: ARROWS, type: 'symbol', source: SOURCE, filter: route, layout: { 'symbol-placement': 'line', 'symbol-spacing': 110, 'icon-image': CHEVRON, 'icon-allow-overlap': true, 'icon-ignore-placement': true, 'icon-rotation-alignment': 'map' } });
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
      'text-field': ['get', 'label'], 'text-font': ['Noto Sans Bold'], 'text-size': finger ? 15 : 13, 'text-allow-overlap': true, 'text-ignore-placement': true,
      'icon-image': ['match', ['get', 'role'], 'start', START, 'goal', GOAL, ''], 'icon-allow-overlap': true, 'icon-ignore-placement': true
    }, paint: { 'text-color': ['case', ['get', 'selected'], '#ffffff', c.fill] } });
    map.addSource(CURSOR_SOURCE, { type: 'geojson', data: this.cursorFeatures() });
    map.addLayer({ id: CURSOR, type: 'circle', source: CURSOR_SOURCE, paint: { 'circle-radius': 6, 'circle-color': SELECTED, 'circle-stroke-width': 2, 'circle-stroke-color': c.line } });
  };

  private features(): GeoJSON.FeatureCollection {
    const pts = this.points, line = unwrapped(pts).map(p => [p.lon, p.lat]), features: GeoJSON.Feature[] = [];
    if (pts.length >= 2) features.push({ type: 'Feature', properties: { kind: 'route' }, geometry: { type: 'LineString', coordinates: line } });
    const along = cumulativeM(pts);
    for (let i = 0; i + 1 < pts.length; i++) {
      features.push({ type: 'Feature', properties: { kind: 'leg', label: distanceText(along[i + 1]! - along[i]!, this.units) }, geometry: { type: 'LineString', coordinates: line.slice(i, i + 2) } });
    }
    for (const mid of this.mids()) features.push({ type: 'Feature', properties: { kind: 'mid' }, geometry: { type: 'Point', coordinates: [mid.lon, mid.lat] } });
    // Start and goal wear their own marks; turnpoints between them their number.
    const role = (i: number) => i === 0 ? 'start' : i === pts.length - 1 ? 'goal' : 'tp';
    pts.forEach((p, i) => features.push({ type: 'Feature', properties: { kind: 'tp', role: role(i), label: role(i) === 'tp' ? String(i) : '', selected: i === this.selectedIndex }, geometry: { type: 'Point', coordinates: [p.lon, p.lat] } }));
    return { type: 'FeatureCollection', features };
  }

  /** Repaints on the next frame; drags call it per pointer move. */
  private render(): void {
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = 0;
      (this.options.map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData(this.features());
      this.placeBubble();
    });
  }

  /** The handle under a container point, turnpoints first. */
  private hitAt(x: number, y: number, radius: number): Hit | null {
    if (this.readOnly) return null;
    const map = this.options.map;
    let best: Hit | null = null, bestD = radius;
    this.points.forEach((p, i) => {
      const at = map.project([p.lon, p.lat]), d = Math.hypot(at.x - x, at.y - y);
      if (d <= bestD) { best = { kind: 'tp', index: i }; bestD = d; }
    });
    if (best) return best;
    for (const mid of this.mids()) {
      const at = map.project([mid.lon, mid.lat]), d = Math.hypot(at.x - x, at.y - y);
      if (d <= bestD) { best = { kind: 'mid', ...mid }; bestD = d; }
    }
    return best;
  }

  /** Insert handles bisect the drawn Mercator line, in the camera's copy of the world. */
  private mids() {
    const map = this.options.map, pts = this.points, minLeg = this.lastPointer === 'mouse' ? MID_MIN_MOUSE : MID_MIN_TOUCH;
    if (this.readOnly || pts.length >= MAX_TURNPOINTS) return [];
    const center = map.getCenter().lng;
    return pts.slice(1).flatMap((to, i) => {
      const from = pts[i]!, start = lonNear(from.lon, center), end = lonNear(to.lon, start);
      const a = map.project([start, from.lat]), b = map.project([end, to.lat]);
      return Math.hypot(a.x - b.x, a.y - b.y) < minLeg ? [] : [
        { index: i, lat: invMercY((mercY(from.lat) + mercY(to.lat)) / 2), lon: (start + end) / 2 }
      ];
    });
  }

  private local(event: { clientX: number; clientY: number }) {
    const box = this.container.getBoundingClientRect();
    return { x: event.clientX - box.left, y: event.clientY - box.top };
  }

  private readonly down = (event: PointerEvent): void => {
    if (this.readOnly) return;
    // The aim and the toolbar are buttons: a press on them is never a handle drag or a long press.
    if (event.target instanceof Node && (this.aimer?.contains(event.target) || this.bubble?.contains(event.target))) return;
    this.lastPointer = event.pointerType;
    // A pen barrel's right button sets this again from its mousedown, which follows.
    if (event.pointerType !== 'mouse') this.rightDown = null;
    if (this.isDrawing) return;
    if (this.gesture) { this.cancel(); return; } // A second finger: the map's pinch wins.
    if (event.button !== 0) return;
    const at = this.local(event), hit = this.hitAt(at.x, at.y, event.pointerType === 'mouse' ? HIT_MOUSE : HIT_TOUCH);
    if (!hit) {
      if (event.pointerType !== 'mouse') this.startPress(event, at);
      return;
    }
    if (hit.kind === 'mid' && this.points.length >= MAX_TURNPOINTS) return;
    event.stopPropagation();
    const before = [...this.points];
    let index = hit.index;
    if (hit.kind === 'mid') {
      this.points.splice(index + 1, 0, { lat: hit.lat, lon: lonNear(hit.lon, 0) });
      index += 1;
    }
    this.lockMap(true);
    if (hit.kind === 'mid') this.showReading(false);
    this.container.style.cursor = 'grabbing';
    this.gesture = { kind: 'drag', pointerId: event.pointerId, index, startX: at.x, startY: at.y, moved: hit.kind === 'mid', inserted: hit.kind === 'mid', before };
    this.listen(true);
    this.render();
  };

  private startPress(event: PointerEvent, at: { x: number; y: number }): void {
    const timer = setTimeout(() => {
      const gesture = this.gesture;
      if (gesture?.kind !== 'press') return;
      this.endGesture();
      if (this.points.length >= MAX_TURNPOINTS) return;
      const ll = this.options.map.unproject([gesture.startX, gesture.startY]).wrap();
      this.consumedUntil = performance.now() + 800;
      this.options.onEdit([...this.points, this.snapped({ lat: ll.lat, lon: ll.lng })]);
    }, LONG_PRESS_MS);
    this.gesture = { kind: 'press', pointerId: event.pointerId, startX: at.x, startY: at.y, timer };
    this.listen(true, true);
  }

  private readonly move = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    const at = this.local(event);
    if (gesture.kind === 'press') {
      if (Math.hypot(at.x - gesture.startX, at.y - gesture.startY) > SLOP_PX) this.endGesture();
      return;
    }
    if (!gesture.moved && Math.hypot(at.x - gesture.startX, at.y - gesture.startY) <= SLOP_PX / 2) return;
    if (!gesture.moved) this.showReading(false);
    gesture.moved = true;
    event.preventDefault();
    const ll = this.options.map.unproject([at.x, at.y]).wrap();
    this.points[gesture.index] = { lat: ll.lat, lon: ll.lng };
    this.render();
  };

  private readonly up = (event: PointerEvent): void => {
    const gesture = this.gesture;
    if (!gesture || event.pointerId !== gesture.pointerId) return;
    this.endGesture();
    if (gesture.kind !== 'drag') return;
    this.consumedUntil = performance.now() + 400;
    if (!gesture.moved) { this.select(gesture.index === this.selectedIndex ? null : gesture.index); return; }
    this.points[gesture.index] = this.snapped(this.points[gesture.index]!);
    this.options.onEdit([...this.points]);
  };

  private readonly cancelPress = (): void => {
    if (this.gesture?.kind === 'press') this.endGesture();
  };

  private endGesture(): void {
    const gesture = this.gesture;
    if (!gesture) return;
    if (gesture.kind === 'press') clearTimeout(gesture.timer);
    else this.lockMap(false);
    this.gesture = null;
    this.listen(false);
    this.container.style.cursor = '';
  }

  /** Window listeners for a gesture; a press stays passive so it never holds up the map's pan. */
  private listen(on: boolean, passive = false): void {
    const win = this.container.ownerDocument.defaultView;
    if (!win) return;
    if (!on) { win.removeEventListener('pointermove', this.move as EventListener); win.removeEventListener('pointerup', this.up as EventListener); win.removeEventListener('pointercancel', this.cancelGesture as EventListener); return; }
    win.addEventListener('pointermove', this.move as EventListener, { passive });
    win.addEventListener('pointerup', this.up as EventListener);
    win.addEventListener('pointercancel', this.cancelGesture as EventListener);
  }

  private readonly cancelGesture = (event: PointerEvent): void => {
    if (event.pointerId === this.gesture?.pointerId) this.cancel();
  };

  /** While a handle moves, one finger or the mouse drags it and the map stays still. */
  private lockMap(lock: boolean): void {
    const { dragPan, touchZoomRotate } = this.options.map;
    for (const handler of [dragPan, touchZoomRotate]) if (lock) handler.disable(); else handler.enable();
  }

  private snapped(point: Turnpoint): Turnpoint {
    const site = this.options.snap(point, this.options.map.getZoom());
    return site ? {
      lat: site.lat, lon: site.lon,
      ...(site.name ? { name: site.name } : {}),
      ...(site.altitude !== undefined && Number.isFinite(site.altitude) ? { launchAltM: site.altitude } : {})
    } : { lat: point.lat, lon: point.lon };
  }

  private readonly rightPress = (event: MouseEvent): void => {
    if (event.button === 2) this.rightDown = this.local(event);
  };

  /** Right-click: delete the turnpoint under the pointer, else append; a right-drag rotated the map instead. */
  private readonly context = (event: MapMouseEvent): void => {
    if (this.readOnly) return;
    const start = this.rightDown;
    this.rightDown = null;
    event.originalEvent.preventDefault();
    // A finger's or pen's long press fires contextmenu too, with no right button down; the press timer owns that gesture.
    if ((!start && this.lastPointer !== 'mouse') || this.isDrawing || (start && Math.hypot(start.x - event.point.x, start.y - event.point.y) > SLOP_PX)) return;
    event.preventDefault();
    const hit = this.hitAt(event.point.x, event.point.y, HIT_MOUSE);
    if (hit?.kind === 'tp') { this.remove(hit.index); return; }
    if (this.points.length >= MAX_TURNPOINTS) return;
    const at = event.lngLat.wrap();
    this.options.onEdit([...this.points, this.snapped({ lat: at.lat, lon: at.lng })]);
  };

  private readonly double = (event: MapMouseEvent): void => {
    const hit = this.hitAt(event.point.x, event.point.y, this.lastPointer === 'mouse' ? HIT_MOUSE : HIT_TOUCH);
    if (!hit) return;
    event.preventDefault();
    // A finger's double tap zooms nothing here and deletes nothing: touch deletes through the bubble.
    if (hit.kind === 'tp' && this.lastPointer === 'mouse') this.remove(hit.index);
  };

  /** Deletes turnpoint `index`, keeping at least two. */
  remove(index: number): void {
    if (this.points.length <= 2) return;
    this.select(null);
    this.options.onEdit(this.points.filter((_, i) => i !== index));
  }

  private readonly hover = (event: MapMouseEvent): void => {
    if (this.gesture || this.isDrawing) return;
    const hit = this.hitAt(event.point.x, event.point.y, HIT_MOUSE);
    this.container.style.cursor = hit ? (hit.kind === 'tp' ? 'grab' : 'copy') : '';
  };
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
  context.fillStyle = '#ffffff'; context.strokeStyle = '#ffffff'; context.lineWidth = 3; context.lineJoin = 'round';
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
  context.lineJoin = 'round';
  for (let row = 0; row < rows; row++) for (let col = 0; col < cols; col++) { quad(col, row); context.fillStyle = (row + col) % 2 ? '#0b1b28' : '#ffffff'; context.fill(); }
  // The banner's edge in white, so its dark squares hold against the dark turnpoint.
  context.beginPath();
  for (let col = 0; col <= cols; col++) context.lineTo(left + col * cell, top + wave(col));
  for (let col = cols; col >= 0; col--) context.lineTo(left + col * cell, top + rows * cell + wave(col));
  context.closePath(); context.strokeStyle = '#ffffff'; context.lineWidth = 1.6; context.stroke();
  context.lineCap = 'round'; context.lineWidth = 3; context.beginPath(); context.moveTo(13.5, 10); context.lineTo(13.5, 42); context.stroke();
  return context.getImageData(0, 0, 52, 52);
}

/** A `size` square 2D context for a map icon. */
function iconContext(size: number) {
  const canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
  return canvas.getContext('2d') as CanvasRenderingContext2D | OffscreenCanvasRenderingContext2D;
}

/** A wind arrow, shaft and head, pointing up (rotated to where the wind blows), drawn at 2× in `colour` on a `halo`. */
function windArrow(colour: string, halo: string): ImageData {
  const context = iconContext(40);
  const draw = () => { context.beginPath(); context.moveTo(20, 36); context.lineTo(20, 8); context.moveTo(11, 17); context.lineTo(20, 6); context.lineTo(29, 17); context.stroke(); };
  context.lineCap = 'round'; context.lineJoin = 'round';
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
  context.lineCap = 'round'; context.lineJoin = 'round';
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
  context.strokeStyle = colour; context.lineWidth = 3.2; context.lineCap = 'round'; context.lineJoin = 'round';
  context.beginPath(); context.moveTo(8, 6); context.lineTo(15, 12); context.lineTo(8, 18); context.stroke();
  return context.getImageData(0, 0, size, size);
}
