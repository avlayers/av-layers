import { h, type VNode } from 'preact';

/**
 * Every chrome glyph the preview draws, by id: `<Glyph id="close" width={12} height={12} />` in TSX,
 * `glyphHtml('tol', { width: 11, height: 11 })` in imperative islands. Attributes override the glyph's
 * paint; both add `class="glyph"` and `aria-hidden`. Windgram chart glyphs live in `@av/windgram`.
 */
interface Shape { readonly tag: 'circle' | 'g' | 'path' | 'polygon' | 'rect'; readonly attrs: Readonly<Record<string, string>>; readonly children?: readonly Shape[] }
interface GlyphRecord { readonly viewBox: string; readonly paint: Readonly<Record<string, string>>; readonly shapes: readonly Shape[] }
type Attrs = Readonly<Record<string, string | number | undefined>>;

const path = (d: string, attrs: Record<string, string> = {}): Shape => ({ tag: 'path', attrs: { d, ...attrs } });
const circle = (cx: string, cy: string, r: string, attrs: Record<string, string> = {}): Shape => ({ tag: 'circle', attrs: { cx, cy, r, ...attrs } });
const stroke = (width: string, linejoin = true) => ({ fill: 'none', stroke: 'currentColor', 'stroke-width': width, 'stroke-linecap': 'round', ...(linejoin ? { 'stroke-linejoin': 'round' } : {}) });
const glyph = (viewBox: string, paint: Record<string, string>, ...shapes: Shape[]): GlyphRecord => ({ viewBox, paint, shapes });
/** A 24×24 row glyph: Field and overlay buttons, the point card, the readout. */
const row = (...shapes: Shape[]) => glyph('0 0 24 24', stroke('1.9'), ...shapes);
/** The Stars Field's filled star; the readout draws it too. */
const STAR_POINTS = '12,2.6 15.29,8.07 21.51,9.51 17.33,14.33 17.88,20.69 12,18.2 6.12,20.69 6.67,14.33 2.49,9.51 8.71,8.07';

/** Map-chrome glyphs the standalone `/launches` bundle never reaches (`vite.config.ts` sets `import.meta.env.LAUNCHES`). */
const MAP_GLYPHS = import.meta.env.LAUNCHES ? null : ({
  // Two contour lines, one bold.
  'convergence-lines': row(path('M3 16c3-4.5 6-4.5 9-1s6 3.5 9-1', { 'stroke-width': '2.4' }), path('M3 9.5c3-3.5 6-3.5 9-.8s6 2.7 9-.8')),
  'wind-barbs': row(circle('5.5', '17.5', '1.7'), path('M6.8 16.2 17.8 4.8m0 0 3.7 3m-6.8 0 3 2.5')),
  'wind-hybrid': row(path('M3 7c3.2-2.4 5.8 2.4 9.2 0s4.8-1.8 7.3.4M3 13c2.8-2 5 1.8 8 0'), path('M13.5 18.2 19.5 9.5m0 0 2.5 2.2')),
  // Overlapping cloud decks with ≥3u gap at 15–18 px: Cloud cover Field, distinct from Cloud base and Clouds.
  'cloud-cover': row(path('M4.5 19.5h10.2a3.2 3.2 0 0 0 .4-6.37A4.5 4.5 0 0 0 5.6 12a3 3 0 0 0-1.1 7.5Z'), path('M11.8 5.8a4 4 0 0 1 7.1 2.2 2.7 2.7 0 0 1 1.1 5.2')),
  isobars: row(
    path('M2.6 13.8C3.5 7 8.4 3.2 16 3.4c2.3.1 4.1.7 5.4 1.8'),
    path('M5.2 19C6.2 11.8 10.4 8.2 17.2 8.4c1.6.1 2.9.5 4 1.3', { 'stroke-width': '1.65' }),
    path('M14.2 13.5v6.4M19.2 13.5v6.4M14.2 16.7h5', { 'stroke-width': '2.0' })
  ),
  // Route strip tools. Fit: corners closing in on the route; Loop: the route coming home; Reverse: run the other way.
  fit: glyph('0 0 24 24', stroke('2'), path('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5'), path('M8 15l3-5 2 3 3-4', { 'stroke-width': '1.7' })),
  loop: glyph('0 0 24 24', stroke('2'), path('M19.5 12A7.5 7.5 0 1 1 17 6.4'), path('M18 2.8v4h-4')),
  reverse: glyph('0 0 24 24', stroke('2'), path('M4 8h14m-3.5-3.5L18 8l-3.5 3.5M20 16H6m3.5-3.5L6 16l3.5 3.5')),
  undo: glyph('0 0 24 24', stroke('2'), path('M9 14 4 9l5-5M4 9h10.5a5.5 5.5 0 0 1 0 11H11')),
  draw: glyph('0 0 24 24', stroke('2'), path('M13.5 4.5 19.5 10.5 16 18 5 20l2-11z'), path('M5 20l5.6-5.6'), circle('12', '12', '1.6')),
  /** Add a turnpoint: a plus on a map pin. */
  'add-point': glyph('0 0 24 24', stroke('2'), path('M12 21s-6.5-6.1-6.5-11a6.5 6.5 0 0 1 13 0c0 4.9-6.5 11-6.5 11z'), path('M12 7v6M9 10h6')),
  /** The add-point aim: open crosshair with a centre dot. */
  aim: glyph('0 0 44 44', { fill: 'none', stroke: 'currentColor', 'stroke-width': '2.4', 'stroke-linecap': 'round' }, path('M22 4v12M22 28v12M4 22h12M28 22h12'), circle('22', '22', '2.4', { fill: 'currentColor', stroke: 'none' })),
  orbit: row(path('M12 2v20M8 6l4-4 4 4M8 18l4 4 4-4M2 12h20M6 8l-4 4 4 4M18 8l4 4-4 4')),
  // The map compass's needle: the north half takes the hazard red from `.compass-north`.
  compass: glyph('0 0 24 24', { fill: 'currentColor' }, path('M12 2.5 16 12H8z', { class: 'compass-north' }), path('M8 12h8l-4 9.5z')),
  locate: glyph('0 0 24 24', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.7' }, circle('12', '12', '6.8'), circle('12', '12', '2.2'), path('M12 2v3.5m0 13V22M2 12h3.5m13 0H22')),
  satellite: row(path('m10.5 7.5 6 6-3 3-6-6 3-3ZM5.3 3.7l3.7 3.7-2.6 2.6-3.7-3.7 2.6-2.6Zm11.3 11.3 3.7 3.7-2.6 2.6-3.7-3.7 2.6-2.6ZM4 16a4 4 0 0 0 4 4M4 12.2A7.8 7.8 0 0 0 11.8 20')),
  peek: glyph('0 0 24 24', { fill: 'none', stroke: 'currentColor', 'stroke-width': '1.8' }, path('M2.2 12s3.6-6.3 9.8-6.3 9.8 6.3 9.8 6.3-3.6 6.3-9.8 6.3S2.2 12 2.2 12Z'), circle('12', '12', '2.8')),
  'route-planner': glyph('0 0 24 24', stroke('1.8'), circle('5', '18', '2.2'), circle('19', '6', '2.2'), path('M7 16.5 11 12l3 2.5 3.6-6.6')),
  'xc-distance': row(path('M12 4.6 19.8 18.2H4.2Z'), circle('12', '4.6', '1.7', { fill: 'currentColor' }), circle('19.8', '18.2', '1.7', { fill: 'currentColor' }), circle('4.2', '18.2', '1.7', { fill: 'currentColor' })),
  // The touch reticle: ring, north tick and a downwind arrow drawn twice, a dark edge under the barb colour.
  reticle: glyph('0 0 44 44', {}, circle('22', '22', '17'), path('M22 3v6', { class: 'reticle-north' }), {
    tag: 'g', attrs: { class: 'reticle-arrow' },
    children: [path('M22 33V12m-5 5 5-5 5 5', { class: 'reticle-arrow-edge' }), path('M22 33V12m-5 5 5-5 5 5', { class: 'reticle-arrow-fill' })]
  }),
  'wind-mini': glyph('0 0 16 12', stroke('1.65'), path('M1.5 3.5h9.2a1.8 1.8 0 1 0-1.6-2.6M1.5 7h11.5a1.8 1.8 0 1 1-1.6 2.6M1.5 10.2h6.2')),
  snowglobe: glyph('0 0 24 24', stroke('1.85'),
    path('M4.2 16.2a8.3 8.3 0 1 1 15.6 0'),
    path('M5.5 16.2 9.8 10.5l2.7 3.2 2.4-2.5 3.6 5'),
    path('M4.8 16.2h14.4M7 19.5h10')
  ),
  book: row(
    path('M3 5.5A2.5 2.5 0 0 1 5.5 3H12v16.5H5.5A2.5 2.5 0 0 0 3 22V5.5Z'),
    path('M21 5.5A2.5 2.5 0 0 0 18.5 3H12v16.5h6.5A2.5 2.5 0 0 1 21 22V5.5Z')
  ),
  // Row: stacked map sheets, the forecast field drawn over the base map.
  field: row(path('M12 4.2 3.5 8.6 12 13l8.5-4.4L12 4.2Z'), path('m3.5 12.6 8.5 4.4 8.5-4.4M3.5 16.4l8.5 4.4 8.5-4.4')),
  // Up from the ground to the ceiling: how high.
  lift: row(path('M5 4.5h14'), path('M12 20V8.5M8 12.5l4-4 4 4'), path('M7 20h10')),
  ridge: glyph('0 0 24 18', { fill: 'currentColor' },
    path('M2 16.5h20l-5.9-7.8a1 1 0 0 0-1.5-.1l-3.4 3.8C9 14.7 6.1 15.5 2 16.5Z'),
    path('M1.5 12.2c5.8 0 7.3-3.3 10.7-6.7 2.1-2.1 4.6-2.6 8.9-2.6M17.7 1l3.8 2-3.2 3.3', { ...stroke('2'), stroke: 'var(--av-focus)' })
  ),
  // A glider corkscrewing up in a thermal: how strong.
  climb: row(
    path('M6.5 19.5c0 .9 2.5 1.5 5.5 1.5s5.5-.6 5.5-1.5-2.5-1.5-5.5-1.5-5.5-.7-5.5-1.6 2.5-1.5 5.5-1.5 5.5-.6 5.5-1.5-2.5-1.5-5.5-1.5-5.5-.7-5.5-1.6 2.5-1.5 5.5-1.5'),
    path('M12 8.8V3.5M9.2 6.3 12 3.5l2.8 2.8')
  ),
  // Two flows meeting from either side and rising where they meet.
  convergence: row(path('M2.5 15h5.5M5.8 12.8 8 15l-2.2 2.2M21.5 15H16m2.2-2.2L16 15l2.2 2.2'), path('M12 18V4.5M8.8 7.7 12 4.5l3.2 3.2')),
  ascent: row(path('M12 20V4M5 11l7-7 7 7')),
  // A parcel rising from the ground between cloud flanks: CAPE.
  parcel: row(circle('12', '19', '1.9'), path('M12 16.5V4.5M8.6 7.9 12 4.5l3.4 3.4'), path('M5.5 20.5c1.6-1.4 2.4-3.4 2.4-6.2M18.5 20.5c-1.6-1.4-2.4-3.4-2.4-6.2')),
  // A volume of airspace: a cylinder, as a CTR is drawn.
  airspace: row(path('M4 7.5c0-1.9 3.6-3.4 8-3.4s8 1.5 8 3.4-3.6 3.4-8 3.4-8-1.5-8-3.4Z'), path('M4 7.5v9c0 1.9 3.6 3.4 8 3.4s8-1.5 8-3.4v-9')),
  windgram: glyph('0 0 24 24', stroke('2.2', false), path('M4 20V4M4 20h16M8 16l3-5 3 3 5-8')),
  models: glyph('0 0 24 24', stroke('2.2', false), path('M5 6h14M5 12h10M5 18h6')),
  // The Windgram bar's Sounding button draws the same.
  sounding: glyph('0 0 24 24', stroke('2.2', false), path('M4 3v18h17M9 18 19 6M8 15l4-1 1-3 1-6', { 'stroke-width': '1.8' })),
  meteogram: glyph('0 0 24 24', stroke('2.2', false), path('M6 20v-4M10 20v-7M14 20v-3M18 20v-6M4 9c3-4 6 1 9-2s5-3 7-2')),
  'full-screen': glyph('0 0 24 24', stroke('2.2'), path('M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5')),
  'full-screen-exit': glyph('0 0 24 24', stroke('2.2'), path('M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5')),
  // The Windgram's day views: one day column, three day columns.
  day: glyph('0 0 12 14', { fill: 'currentColor' }, { tag: 'rect', attrs: { x: '3.5', y: '1', width: '5', height: '12', rx: '1.4' } }),
  days: glyph('0 0 18 14', { fill: 'currentColor' }, ...['0.5', '6.5', '12.5'].map(x => ({ tag: 'rect', attrs: { x, y: '1', width: '5', height: '12', rx: '1.2' } }) as const)),
  route: glyph('0 0 24 24', stroke('2.2', false), path('M5 19l5-9 5 5 4-10M5 19h.01M19 5h.01')),
  download: glyph('0 0 24 24', stroke('2'), path('M12 4v11M7.5 10.5 12 15l4.5-4.5M4.5 15.5V19h15v-3.5')),
  trash: glyph('0 0 24 24', stroke('2'), path('M4 7h16M10 7V4.5h4V7M6.5 7l1 13h9l1-13M10 11v5M14 11v5')),
  /** A phone taking the app in. */
  install: glyph('0 0 24 24', stroke('1.9'), path('M8.5 3.5H7A1.5 1.5 0 0 0 5.5 5v14A1.5 1.5 0 0 0 7 20.5h10a1.5 1.5 0 0 0 1.5-1.5V5A1.5 1.5 0 0 0 17 3.5h-1.5'), path('M12 3v9.5M9 9.5l3 3 3-3M10.5 17.5h3')),
  /** A link out: an arrow leaving a box. */
  external: glyph('0 0 24 24', stroke('2'), path('M14 4h6v6M20 4l-9 9M18 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V7a1 1 0 0 1 1-1h5')),
  qr: glyph('0 0 24 24', stroke('2'), path('M4 4h6v6H4zM14 4h6v6h-6zM4 14h6v6H4zM14 14h2v2h-2zM18 18h2v2h-2zM14 18h2')),
  back: glyph('0 0 24 24', stroke('2.2'), path('M19 12H5m6-6-6 6 6 6')),
  // The conventional gear: Feather's `settings` outline (MIT, THIRD_PARTY_NOTICES.txt).
  settings: glyph('0 0 24 24', stroke('1.7'), circle('12', '12', '3'), path('M19.4 15a1.65 1.65 0 0 0 .33 1.82l.06.06a2 2 0 1 1-2.83 2.83l-.06-.06a1.65 1.65 0 0 0-1.82-.33 1.65 1.65 0 0 0-1 1.51V21a2 2 0 1 1-4 0v-.09A1.65 1.65 0 0 0 9 19.4a1.65 1.65 0 0 0-1.82.33l-.06.06a2 2 0 1 1-2.83-2.83l.06-.06a1.65 1.65 0 0 0 .33-1.82 1.65 1.65 0 0 0-1.51-1H3a2 2 0 1 1 0-4h.09A1.65 1.65 0 0 0 4.6 9a1.65 1.65 0 0 0-.33-1.82l-.06-.06a2 2 0 1 1 2.83-2.83l.06.06a1.65 1.65 0 0 0 1.82.33H9a1.65 1.65 0 0 0 1-1.51V3a2 2 0 1 1 4 0v.09a1.65 1.65 0 0 0 1 1.51 1.65 1.65 0 0 0 1.82-.33l.06-.06a2 2 0 1 1 2.83 2.83l-.06.06a1.65 1.65 0 0 0-.33 1.82V9a1.65 1.65 0 0 0 1.51 1H21a2 2 0 1 1 0 4h-.09a1.65 1.65 0 0 0-1.51 1Z')),
  plus: glyph('0 0 24 24', stroke('2', false), path('M12 5v14M5 12h14')),
  minus: glyph('0 0 24 24', stroke('2', false), path('M5 12h14')),
  // An arrow down into a tray: keep this area on the device.
  offline: glyph('0 0 24 24', stroke('1.8'), path('M12 4v10.5M7.5 10.5 12 15l4.5-4.5M5 19.5h14')),
  // Crossed signal arcs: the browser reports no network connection.
  'no-signal': glyph('0 0 24 24', stroke('2'),
    path('M3 3l18 18'),
    path('M2.2 9.7a13.8 13.8 0 0 1 2.4-1.8M10.2 5.8a13.8 13.8 0 0 1 11.6 3.9'),
    path('M5.5 13a9.2 9.2 0 0 1 2.2-1.6M13.1 10.4a9.2 9.2 0 0 1 5.4 2.6'),
    path('M8.75 16.25a4.6 4.6 0 0 1 6.5 0'),
    circle('12', '19.5', '1.1', { fill: 'currentColor', stroke: 'none' })
  ),
  retry: glyph('0 0 24 24', stroke('1.9'), path('M19.5 12a7.5 7.5 0 1 1-2.2-5.3M19.5 4.5v4.2h-4.2')),
  'pause-bars': glyph('0 0 10 12', { fill: 'currentColor' }, { tag: 'rect', attrs: { x: '1', width: '3', height: '12', rx: '1' } }, { tag: 'rect', attrs: { x: '6', width: '3', height: '12', rx: '1' } }),
  // Toast tones.
  info: glyph('0 0 16 16', stroke('1.8'), circle('8', '8', '6.5'), path('M8 7.2v3.6M8 5h.01')),
  error: glyph('0 0 16 16', stroke('1.8'), circle('8', '8', '6.5'), path('m5.6 5.6 4.8 4.8m0-4.8-4.8 4.8')),
  busy: glyph('0 0 16 16', stroke('1.8'), path('M8 1.5a6.5 6.5 0 1 0 6.5 6.5')),
  // Model picker: Auto's crosshair and spark, and a model's ridge line.
  'model-auto': glyph('0 0 24 24', stroke('1.75'),
    circle('10.5', '13', '6.8'), path('M10.5 3.8v2.4M10.5 19.8v2.2M1.5 13h2.2M17.3 13h2.2'),
    circle('10.5', '13', '1.8', { fill: 'currentColor', stroke: 'none' }),
    path('m18.5 2.4.95 2.35L21.8 5.7l-2.35.95-.95 2.35-.95-2.35L15.2 5.7l2.35-.95Z', { fill: 'currentColor', stroke: 'none' })),
  model: glyph('0 0 32 32', {}, path('M2 24 11 8l5 8 5-12 9 20M2 29h28')),
  ground: glyph('0 0 16 15', stroke('1.65'), path('M2 6.5c2.2-1.8 4.2 1.8 6.4 0s3.4-1.4 5.6.3'), path('M1.5 11h13M4.5 11l-1.5 2.4M8.8 11l-1.5 2.4M13.1 11l-1.5 2.4')),
  play: glyph('0 0 10 12', { fill: 'currentColor' }, path('M1.5 1.2v9.6L9.2 6z'))
} satisfies Record<string, GlyphRecord>);

const GLYPHS = {
  ...(MAP_GLYPHS ?? {}) as NonNullable<typeof MAP_GLYPHS>,
  map: row(path('M3.5 6.5 9 4l6 2.5 5.5-2.5v13.5L15 20l-6-2.5-5.5 2.5V6.5Z'), path('M9 4v13.5M15 6.5V20')),
  'star-outline': row(path('M12 3.8l2.5 5.1 5.6.8-4 4 .9 5.6L12 16.6l-5 2.7.9-5.6-4-4 5.6-.8z')),
  star: glyph('0 0 24 24', {}, { tag: 'polygon', attrs: { points: STAR_POINTS, fill: '#ffc83d', stroke: '#e0a106', 'stroke-width': '2.2', 'stroke-linejoin': 'round' } }),
  wind: row(path('M3 7.2h12.2a2.4 2.4 0 1 0-2.1-3.5M3 12h15.2a2.4 2.4 0 1 1-2.1 3.5M3 16.8h8.8')),
  // A cloud over a dashed base line: Cloud base.
  'cloud-base': row(path('M7.2 14h9.6a3.2 3.2 0 0 0 .4-6.37A4.5 4.5 0 0 0 8.1 6.5a3 3 0 0 0-.9 7.5Z'), path('M3 19.5h3.2M10.4 19.5h3.2M17.8 19.5h3.2')),
  clouds: row(path('M6.4 17.8h11.1a3.8 3.8 0 0 0 .5-7.56A5.3 5.3 0 0 0 7.5 8.9a3.6 3.6 0 0 0-1.1 8.9Z')),
  rain: row(path('M6.4 13h10.9a3.3 3.3 0 0 0 .4-6.56A4.6 4.6 0 0 0 8.2 5.2 3.2 3.2 0 0 0 6.4 13Z'), path('m8.6 15.8-1.5 3.9M12.6 15.8l-1.5 3.9M16.6 15.8l-1.5 3.9')),
  // Star rating hazards, one each so a storm and wind aloft read apart at a glance (`features/point/point-card.tsx`).
  storm: row(path('M6.4 13h10.9a3.3 3.3 0 0 0 .4-6.56A4.6 4.6 0 0 0 8.2 5.2 3.2 3.2 0 0 0 6.4 13Z'), path('M13.2 13 10.4 17.4h3.4l-2.6 4.2')),
  gust: row(path('M3 6.5h11.2a2.4 2.4 0 1 0-2.1-3.5'), path('M3 12.5h4.5l2.2-4 3.2 8 2.2-4H21'), path('M3 18.5h8')),
  // Wind against the ground under it: hugging hatched ground, or high over a ridge.
  'wind-low': row(path('M3 8.5h11.2a2.4 2.4 0 1 0-2.1-3.5M3 13.5h15'), path('M2.5 17.5h19M6.5 17.5 5 20.5M11.5 17.5 10 20.5M16.5 17.5 15 20.5')),
  'wind-aloft': row(path('M3 6h11.2a2.4 2.4 0 1 0-2.1-3.5M3 10.5h15'), path('M2.5 21 8 15.5l3.5 3 3.5-4 6.5 6.5')),
  // No entry: the point card's no-go airspace badge.
  'no-go': row(circle('12', '12', '7.6'), path('M6.6 17.4 17.4 6.6')),
  // Dashed ring: incomplete 15 km hazard neighbourhood near a grid edge.
  'grid-edge': row(circle('12', '12', '8', { 'stroke-dasharray': '3.5 3' }), circle('12', '12', '1.6', { fill: 'currentColor', stroke: 'none' })),
  // Point card actions and tools.
  launch: glyph('0 0 24 24', { fill: 'none', stroke: 'var(--av-launch)', 'stroke-linecap': 'round', 'stroke-linejoin': 'round' },
    path('M3.5 11a8.5 8.5 0 0 1 17 0', { 'stroke-width': '2' }),
    path('M3.5 11c1.9-1.3 3.8-1.3 5.7 0 1.9-1.3 3.7-1.3 5.6 0 1.9-1.3 3.8-1.3 5.7 0', { 'stroke-width': '1.5' }),
    path('M4.2 11.3 12 19.5M19.8 11.3 12 19.5M12 11.2v8.3', { 'stroke-width': '1.4' })
  ),
  copy: glyph('0 0 24 24', stroke('2.2'), { tag: 'rect', attrs: { x: '8.5', y: '8.5', width: '12', height: '12', rx: '2.5' } }, path('M15.5 8.5V6a2.5 2.5 0 0 0-2.5-2.5H6A2.5 2.5 0 0 0 3.5 6v7A2.5 2.5 0 0 0 6 15.5h2.5')),
  /** iOS's Share: an arrow up out of a box. */
  share: glyph('0 0 24 24', stroke('1.9'), path('M12 14V3.5M8.5 7 12 3.5 15.5 7'), path('M8.5 10H6.5v10.5h11V10h-2')),
  ellipsis: glyph('0 0 24 24', stroke('2'), path('M5 12h.01M12 12h.01M19 12h.01')),
  close: glyph('0 0 12 12', { stroke: 'currentColor', 'stroke-width': '2', 'stroke-linecap': 'round' }, path('M2 2l8 8M10 2l-8 8')),
  search: glyph('0 0 24 24', stroke('1.9', false), circle('11', '11', '6.5'), path('m20 20-4.2-4.2')),
  check: glyph('0 0 24 24', stroke('2.2'), path('m5 12.5 4.5 4.5L19 7.5')),
  step: row(path('M2 20h10V5h10')),
  visibility: row(path('M3 8h18M5 12h14M2 16h12m4 0h4')),
  terrain: glyph('0 0 16 9', stroke('1.6', false), path('M1 7.5 5.5 2l3 3.5L11 3l4 4.5')),
  /** Clock face: the forecast run ends that day (`features/xc/xc-choices.tsx`). */
  clock: glyph('0 0 16 16', stroke('1.8'), circle('8', '8', '6.4'), path('M8 4.6V8l2.4 1.6')),
  warn: glyph('0 0 16 16', stroke('1.8'), path('M8 1.8 15 14H1zM8 6.5v3.2M8 11.8h.01')),
  tol: glyph('0 0 16 16', stroke('1.65'), path('M8 13.5V3.5m0 0-3 3m3-3 3 3M3 2h10')),
  shear: glyph('0 0 16 16', stroke('1.8'), path('M5 4.5h9m-3-3 3 3-3 3M11 11.5H2m3-3-3 3 3 3'))
} satisfies Record<string, GlyphRecord>;

export type GlyphId = keyof typeof GLYPHS;

function svgAttrs(id: GlyphId, attrs: Attrs): Record<string, string | number> {
  const { class: extra, ...rest } = attrs;
  const all = { class: extra ? `glyph ${extra}` : 'glyph', viewBox: GLYPHS[id].viewBox, ...GLYPHS[id].paint, 'aria-hidden': 'true', ...rest };
  return Object.fromEntries(Object.entries(all).filter(entry => entry[1] !== undefined)) as Record<string, string | number>;
}

const attrHtml = (attrs: Readonly<Record<string, string | number>>) => Object.entries(attrs).map(([key, value]) => ` ${key}="${value}"`).join('');
const shapeHtml = (shape: Shape): string => `<${shape.tag}${attrHtml(shape.attrs)}${shape.children ? `>${shape.children.map(shapeHtml).join('')}</${shape.tag}>` : '/>'}`;
const shapeNode = (shape: Shape, key: number): VNode => h(shape.tag, { key, ...shape.attrs } as Record<string, string | number>, shape.children?.map(shapeNode));

/** Glyph markup for imperative islands. */
export function glyphHtml(id: GlyphId, attrs: Attrs = {}): string {
  return `<svg${attrHtml(svgAttrs(id, attrs))}>${GLYPHS[id].shapes.map(shapeHtml).join('')}</svg>`;
}

/** The same glyph as a Preact node. */
export function Glyph({ id, ...attrs }: Attrs & { id: GlyphId }): VNode {
  return h('svg', svgAttrs(id, attrs), GLYPHS[id].shapes.map(shapeNode));
}

const SVG_NS = 'http://www.w3.org/2000/svg';
function svgNode(doc: Document, tag: string, attrs: Readonly<Record<string, string | number>>, children?: readonly Shape[]): SVGElement {
  const node = doc.createElementNS(SVG_NS, tag);
  for (const [key, value] of Object.entries(attrs)) node.setAttribute(key, String(value));
  if (children) for (const child of children) node.append(svgNode(doc, child.tag, child.attrs, child.children));
  return node;
}

/** The same glyph as an SVG DOM element, for DOM builders outside Preact. */
export function glyphElement(doc: Document, id: GlyphId, attrs: Attrs = {}): SVGElement {
  return svgNode(doc, 'svg', svgAttrs(id, attrs), GLYPHS[id].shapes);
}
