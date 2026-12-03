import { decodeStarReason, STAR_FLAG_STORM, STAR_FLAG_WET, type ApiClient, type PinnedBuild, type StarFactor } from '@av/client';
import type { GlyphId } from '../../ui/glyphs';
import type { NumericReadout } from '../lift-map/lift-map-overlay';

/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance: the route planner, the readout and the reticle. */
export const HAZARD_GLYPH: Partial<Record<StarFactor, GlyphId>> = {
  storm: 'storm', storms: 'storm', 'storm-nearby': 'storm', showers: 'rain', rain: 'rain', gusts: 'gust', 'wind-low': 'wind-low', 'wind-aloft': 'wind-aloft'
};
const STORMY: ReadonlySet<StarFactor> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);

/**
 * A cell's hazard glyphs: its hazard on a `hazard` cell, then a storm nearby and rain from the weather flags when the
 * hazard is not already one; the storm's cloud carries its rain. A rated cell under a coarse hatch shows only its flags.
 */
export function hazardGlyphs(factor: StarFactor | null, flags: number, hazard = true): GlyphId[] {
  const glyphs: GlyphId[] = hazard ? [(factor && HAZARD_GLYPH[factor]) || 'warn'] : [];
  if (flags & STAR_FLAG_STORM && !(factor && STORMY.has(factor))) glyphs.push('storm');
  if (flags & STAR_FLAG_WET && !glyphs.includes('rain') && !glyphs.includes('storm')) glyphs.push('rain');
  return glyphs;
}


/** How long the pointer rests on a cell before its hazard is asked for, so a sweep across a storm sends nothing. */
const DWELL_MS = 120;
const CACHE_SIZE = 256;
const LAYERS = ['star-rating', 'star-rating-reason'] as const;

/**
 * Which hazards a hatched star cell holds. The map's star field carries only the hazard share, so the reason comes
 * from `/samples` at the cell's centre once the pointer rests on it, cached per build, hour and cell; `onChange`
 * repaints the readout and the reticle when one lands.
 */
export class StarHazards {
  private readonly cache = new Map<string, readonly GlyphId[]>();
  private timer: ReturnType<typeof setTimeout> | 0 = 0;
  private waiting: string | null = null;
  private readonly inFlight = new Set<string>();

  /** Aborting `signal` cancels the wait and the requests in flight. */
  constructor(private readonly api: Pick<ApiClient, 'samples'>, private readonly onChange: () => void, private readonly signal: AbortSignal) {
    signal.addEventListener('abort', () => this.cancel(), { once: true });
  }

  /**
   * The hazard glyphs of a reading's hatched cell, or null off one and until they are known (empty when none can be
   * named); asks for them after the pointer rests, and a reading off one drops the wait.
   */
  glyphs(reading: Pick<NumericReadout, 'build' | 'frame' | 'hazardCell'>): readonly GlyphId[] | null {
    const { build, frame, hazardCell: cell } = reading;
    if (!cell || this.signal.aborted) { this.cancel(); return null; }
    const key = `${build.manifest.buildId}|${frame}|${cell.key}`, known = this.cache.get(key);
    if (known) return known;
    if (!build.manifest.layers.includes('star-rating-reason')) return [];
    if (this.waiting !== key && !this.inFlight.has(key)) {
      this.cancel();
      this.waiting = key;
      this.timer = setTimeout(() => { this.timer = 0; this.waiting = null; this.fetch(key, build, frame, cell); }, DWELL_MS);
    }
    return null;
  }

  private cancel(): void {
    if (this.timer) clearTimeout(this.timer);
    this.timer = 0; this.waiting = null;
  }

  private fetch(key: string, build: PinnedBuild, frame: string, cell: { lat: number; lon: number }): void {
    this.inFlight.add(key);
    this.api.samples(build, { points: [{ lat: cell.lat, lon: cell.lon }], frames: [frame], layers: LAYERS, priority: 'background', signal: this.signal })
      .then(response => {
        const hour = response.points[0]?.sample.frames.find(item => item.id === frame);
        const reason = hour?.layers['star-rating-reason'];
        const decoded = reason?.status === 'valid' && reason.value !== null ? decodeStarReason(reason.value) : null;
        this.cache.set(key, hazardGlyphs(decoded?.factor ?? null, decoded?.flags ?? 0, hour?.layers['star-rating']?.status === 'hazard'));
        while (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value!);
        if (!this.signal.aborted) this.onChange();
      })
      // A failed ask stays uncached, so the next rest on the cell asks again.
      .catch(() => undefined)
      .finally(() => this.inFlight.delete(key));
  }
}
