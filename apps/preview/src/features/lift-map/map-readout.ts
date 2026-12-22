import { baseUnitSystem, formatAltitude, formatClimbRate, formatNumber, stormWord, type ApiClient, type DisplayUnits } from '@av/client';
import { LAYERS } from '@av/contracts/layers';
import { peakNetClimbMps } from '@av/contracts/units';
import type { Map, MapMouseEvent } from 'maplibre-gl';
import type { ChannelView, MapChannel } from '../../channels/channel';
import { fieldButton } from '../../layers/channels';
import { glyphHtml, type GlyphId } from '../../ui/glyphs';
import { canHideSink, isLiftLayer, layerRecord } from '../../layers/registry';
import { climbSwatch, swatchHtml } from '../point/tier-colours';
import { ridgeHtml, type RidgeReading } from '../ridge/ridge-readout';
import type { NumericReadout } from './lift-map-overlay';
import type { StarHazards } from '../point/star-hazards';

export type MapReading = NumericReadout | (RidgeReading & Pick<NumericReadout, 'storm'>);

/** Why a point has no value, in the point card's words. */
const STATUS_TEXT = { 'no-lift': 'no usable lift', unavailable: 'unavailable', outside: 'outside coverage' } as const;
const OFFSET_PX = 14;
/** How far from the edge the readout is measured at every move: more than equal-length words can differ by. */
const EDGE_SLACK_PX = 24;

/**
 * One reading as its value in display units, or why there is none; a coarse value reads `≈` and a block's peak `≤`, an up/down field signs
 * its rising values and Climb reads the peak net climb (`–` at or below zero).
 */
export function formatReadout(readout: NumericReadout, units: DisplayUnits): string {
  if (readout.status !== 'valid' || readout.value === null) {
    const status = readout.status === 'valid' ? 'unavailable' : readout.status;
    const scalar = layerRecord(readout.layer).scalar;
    return (status === 'no-lift' && scalar?.veil ? scalar.veilLabel ?? 'not evaluated' : STATUS_TEXT[status]);
  }
  if (readout.layer === 'thermal-velocity') {
    const net = peakNetClimbMps(readout.value);
    return net === null ? '–' : `${readout.coarse ? '≈' : ''}${formatClimbRate(net, units)}`;
  }
  if (readout.layer === 'visibility') {
    const { text, capped } = formatVisibility(readout.value, units);
    const prefix = capped || text.startsWith('<') ? '' : readout.floor ? '≥' : readout.coarse ? '≈' : '';
    return `${prefix}${text}`;
  }
  // A layer scaled to its grid (convergence) can sit well under 0.1 m/s on coarse grids.
  const digits = layerRecord(readout.layer).scalar?.scale ? 2 : 1, sign = canHideSink(readout.layer) && readout.value > 0 ? '+' : '';
  return `${readout.peak ? '≤' : readout.coarse ? '≈' : ''}${sign}${formatValue(readout.value, LAYERS[readout.layer].units, units, digits)}`;
}

const STAR = glyphHtml('star', { width: 14, height: 14 });

/** A hatched star cell's hazards as glyphs, or null until they are known. */
export type HazardLookup = (readout: NumericReadout) => readonly GlyphId[] | null;
const ROW_GLYPH = { width: 15, height: 15, 'stroke-width': '2.2' } as const, READOUT_GLYPH = { ...ROW_GLYPH, class: 'readout-glyph' };
const RIDGE_GLYPH = glyphHtml(fieldButton('ridge').glyph!, READOUT_GLYPH);
/** The map's hazard hatch as a chip, holding the hazards' glyphs once they are known. */
const hazardBadge = (glyphs: readonly GlyphId[] | null): string =>
  `<span class="readout-hazard"${glyphs?.length ? '' : ' data-hatch=""'}>${(glyphs ?? []).map(id => glyphHtml(id, ROW_GLYPH)).join('')}</span>`;

/** `StarHazards` as a lookup that loads it with the first hatched cell; `repaint` runs when hazards land. */
export function lazyHazardLookup(api: Pick<ApiClient, 'samples'>, repaint: () => void, signal: AbortSignal): HazardLookup {
  let hazards: StarHazards | 'loading' | null = null;
  return reading => {
    if (hazards === 'loading') return null;
    if (hazards || !reading.hazardCell) return hazards?.glyphs(reading) ?? null;
    hazards = 'loading';
    import('../point/star-hazards').then(({ StarHazards }) => { hazards = new StarHazards(api, repaint, signal); repaint(); }, () => { hazards = null; });
    return null;
  };
}
const stormless = (glyphs: readonly GlyphId[] | null, storm: NumericReadout['storm']) => storm && glyphs ? glyphs.filter(id => id !== 'storm') : glyphs;
/** A star rating to the half star below it. */
const halfStars = (value: number): number => Math.floor(value * 2 + 1e-6) / 2;

/**
 * A map reading: dry top behind its `▲` badge (0 where there is no lift), climb on the Windgram's
 * climb colour, and each other Field behind its row glyph instead of its name. Markup for the reticle and the readout.
 */
export function readoutHtml(readout: MapReading, units: DisplayUnits, hazards?: HazardLookup): string {
  const field = readout.layer === 'ridge' ? RIDGE_GLYPH + ridgeHtml(readout, units) : fieldHtml(readout, units, hazards);
  return field + (readout.storm ? stormChip(readout.storm) : '');
}

/** The storm under the point, in the key's words: a coarse level's maximum names no cell, so it reads `≈ Storm`. */
function stormChip({ level, coarse }: NonNullable<NumericReadout['storm']>): string {
  const word = coarse ? '≈ Storm' : stormWord(level) ?? 'Storm';
  return `<span class="readout-chip">${glyphHtml('storm', { width: 11, height: 11 })} ${word}</span>`;
}

function fieldHtml(readout: NumericReadout, units: DisplayUnits, hazards?: HazardLookup): string {
  if (isLiftLayer(readout.layer)) return `<span class="tol-badge">▲ Dry top</span>${readout.status === 'no-lift' ? '0' : formatReadout(readout, units)}`;
  if (readout.layer === 'star-rating' && readout.status === 'valid' && readout.value !== null) {
    return `${STAR}<span>${(readout.coarse ? '≈' : '') + halfStars(readout.value)}</span>${readout.hazardNearby ? hazardBadge(null) : ''}`;
  }
  // The storm chip carries the storm on a hazard cell, so the badge drops its own.
  if (readout.hazardCell) return glyphHtml('star-outline', READOUT_GLYPH) + hazardBadge(stormless(hazards?.(readout) ?? null, readout.storm));
  if (readout.cloudTier !== undefined) return glyphHtml('cloud-base', READOUT_GLYPH) + cloudReadout(readout, units);
  const glyph = fieldButton(readout.layer).glyph;
  const lead = readout.layer === 'thermal-velocity' ? '<span class="tol-badge">Dry climb</span>' : glyph ? glyphHtml(glyph, READOUT_GLYPH) : '';
  const text = formatReadout(readout, units);
  return lead + (readout.layer === 'thermal-velocity' && readout.status === 'valid' ? swatchHtml(text, climbSwatch(peakNetClimbMps(readout.value))) : `<span>${text}</span>`);
}

/** Cloud base chips, in the key's words. */
const CLOUD_WORDS = ['', 'maybe', '', 'spreads out'] as const;

/** Cloud base: `blue`, or the base to 100 (`≈` when coarse), then the tier's and the hilltop mark's chips. */
function cloudReadout(readout: NumericReadout, units: DisplayUnits): string {
  const step = baseUnitSystem(units) === 'imperial' ? 100 * 0.3048 : 100;
  const text = readout.value === null ? 'blue' : `${readout.coarse ? '≈' : ''}${formatAltitude(Math.round(readout.value / step) * step, units)}`;
  const chips = [CLOUD_WORDS[readout.cloudTier!], readout.hills ? 'base near hilltops' : ''].filter(Boolean);
  return `<span>${text}</span>${chips.map(chip => `<span class="readout-chip">${chip}</span>`).join('')}`;
}

/** Surface horizontal visibility in km/m (metric) or mi (imperial), floored to each tier's step and capped at clear air (10 km). */
function formatVisibility(metres: number, units: DisplayUnits): { readonly text: string; readonly capped: boolean } {
  if (baseUnitSystem(units) === 'imperial') {
    if (metres >= 10_000) return { text: '6.2+ mi', capped: true };
    const mi = metres / 1609.344;
    if (mi < 0.1) return { text: '< 0.1 mi', capped: false };
    if (mi < 1) return { text: `${Number((Math.floor(mi * 10) / 10).toFixed(1))} mi`, capped: false };
    return { text: `${Number((Math.floor(mi * 2) / 2).toFixed(1))} mi`, capped: false };
  }
  if (metres >= 10_000) return { text: '10+ km', capped: true };
  if (metres < 100) return { text: '< 100 m', capped: false };
  if (metres < 1000) return { text: `${Math.floor(metres / 100) * 100} m`, capped: false };
  if (metres < 5000) return { text: `${Number((Math.floor(metres / 500) * 0.5).toFixed(1))} km`, capped: false };
  return { text: `${Math.floor(metres / 1000)} km`, capped: false };
}

/** A lift height (descriptor unit `m …`), star rating (to the half star below), CAPE (to its 25 J/kg step) or climb rate (`m/s`), converted for imperial display. */
function formatValue(value: number, unit: string, units: DisplayUnits, digits: number): string {
  if (unit === 'stars') return `${halfStars(value)}★`;
  if (unit === 'J/kg') return `${formatNumber(Math.round(value / 25) * 25)} J/kg`;
  return unit.split(' ')[0] === 'm' ? formatAltitude(value, units) : formatClimbRate(value, units, digits);
}

interface MapReadoutOptions {
  read(lat: number, lon: number): MapReading | null;
  enabled(): boolean;
  /** The readout's markup. */
  html(readout: MapReading, lat: number, lon: number): string;
}

/** The readout as a map channel: display changes repaint it, and `refresh` repaints it when the picture under a still pointer changes. */
export interface MapReadout extends MapChannel { refresh(): void }

/**
 * A readout of the value the map draws under a hovering mouse, read from the data already on screen
 * and repainted at most once per animation frame when the pointer moves or the picture under it
 * changes. Touch has the centre reticle instead (`map-reticle.ts`).
 */
export function installMapReadout(map: Map, options: MapReadoutOptions): MapReadout {
  const container = map.getContainer(), element = document.createElement('div');
  element.className = 'map-readout';
  element.setAttribute('aria-hidden', 'true');
  element.hidden = true;
  container.append(element);
  // Where the mouse hovers, or null while it does not.
  let pointer: { lat: number; lon: number; x: number; y: number } | null = null, frame = 0, shown = '', size = { width: 0, height: 0 };
  // A touch screen has no hover until a mouse moves: a tap that a sheet's scrim took still reaches the map as a mouse move.
  let mouse = !globalThis.matchMedia?.('(hover: none)').matches;
  const hide = () => { pointer = null; element.hidden = true; };
  const paint = () => {
    frame = 0;
    if (!pointer || !options.enabled()) { element.hidden = true; return; }
    const readout = options.read(pointer.lat, pointer.lon);
    if (!readout) { element.hidden = true; return; }
    const html = options.html(readout, pointer.lat, pointer.lon);
    // Written only when what it says changes. Measured when that is longer or shorter (figures are tabular, so equal lengths take all but equal room),
    // and always near the right and bottom edges, where the exact size places it: elsewhere a move only follows the pointer and reads no layout.
    // The map's own size is read before the write, while layout is clean.
    const mapWidth = container.clientWidth, mapHeight = container.clientHeight;
    const nearEdge = pointer.x + OFFSET_PX + size.width + EDGE_SLACK_PX > mapWidth || pointer.y + OFFSET_PX + size.height + EDGE_SLACK_PX > mapHeight;
    // No width yet: it was last measured while a card hid it.
    const resized = html.length !== shown.length || element.hidden || nearEdge || !size.width;
    if (html !== shown) element.innerHTML = shown = html;
    element.hidden = false;
    if (resized) size = { width: element.offsetWidth, height: element.offsetHeight };
    const { width, height } = size;
    // Flip to the pointer's other side near the right and bottom edges, which clip.
    // Leave the right rail clear when the whole chip fits to the left of the pointer.
    const left = pointer.x - OFFSET_PX - width, right = pointer.x + OFFSET_PX;
    const x = right + width > mapWidth - (left >= 0 ? 64 : 0) ? left : right;
    const y = pointer.y + OFFSET_PX + height > mapHeight ? pointer.y - OFFSET_PX - height : pointer.y + OFFSET_PX;
    element.style.transform = `translate(${Math.round(Math.max(0, x))}px, ${Math.round(Math.max(0, y))}px)`;
  };
  const schedule = () => { if (pointer) frame ||= requestAnimationFrame(paint); };
  // MapLibre's mousemove carries a MouseEvent with no pointer type, and a tap emulates one; pointer events say which device moved.
  const onPointer = (event: PointerEvent) => { mouse = event.pointerType === 'mouse'; if (!mouse) hide(); };
  const onMove = (event: MapMouseEvent) => {
    if (!mouse || map.isMoving()) return;
    pointer = { lat: event.lngLat.lat, lon: event.lngLat.lng, x: event.point.x, y: event.point.y };
    schedule();
  };
  const canvas = map.getCanvasContainer();
  canvas.addEventListener('pointerdown', onPointer, { passive: true });
  canvas.addEventListener('pointermove', onPointer, { passive: true });
  map.on('mousemove', onMove);
  map.on('mouseout', hide);
  map.on('movestart', hide);
  return {
    update: (_view: ChannelView) => schedule(),
    refresh: schedule,
    clear: hide,
    destroy() {
      canvas.removeEventListener('pointerdown', onPointer); canvas.removeEventListener('pointermove', onPointer);
      map.off('mousemove', onMove); map.off('mouseout', hide); map.off('movestart', hide);
      if (frame) cancelAnimationFrame(frame);
      element.remove();
    }
  };
}
