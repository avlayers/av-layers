import { boltLevel, checkedHour, STORM_WORD_FACTORS, stormWord, type HazardId, type HourAssessment, type StarFactor } from '@av/client';
import type { GlyphId } from '../../ui/glyphs';

const STORM_NEARBY = 'Storm nearby';
/** One mark per blocked hour. A storm in the outer ring only caps a rating. */
export type HazardCause = Exclude<HazardId, 'storm-ring'>;
const HARD_CAUSES: readonly HazardCause[] = ['storm', 'storm-nearby', 'wind-low', 'wind-aloft', 'gusts', 'showers', 'rain'];
export const primaryHazard = (hour: HourAssessment): HazardCause | undefined =>
  hour.status === 'hazard' ? HARD_CAUSES.find(id => hour.hazards.some(h => h.id === id)) : undefined;

/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance: the route planner, the readout and the reticle. */
export const HAZARD_GLYPH: Record<HazardCause, GlyphId> & Partial<Record<StarFactor, GlyphId>> = {
  storm: 'storm', storms: 'storm', 'storm-nearby': 'storm', showers: 'rain', rain: 'rain', gusts: 'gust', 'wind-low': 'wind-low', 'wind-aloft': 'wind-aloft'
};
/** Star factors that are a hazard to fly in, as the card's short badge. */
export const HAZARD_WORD: Record<HazardCause | 'hazard-data-missing', string> & Partial<Record<StarFactor, string>> = {
  storm: 'Storm', storms: 'Storm', 'storm-nearby': STORM_NEARBY, showers: 'Showers', rain: 'Precip', gusts: 'Gusts',
  'wind-low': 'Low-level wind', 'wind-aloft': 'Wind aloft', 'hazard-data-missing': 'Missing data'
};

type Item = { glyph: GlyphId; word: string };

/**
 * An hour's hazards (`assessHour`), glyph and word: a hazard hour's factor first, then the bolt ("Storm", or "Storm, model
 * lightning" at level 3, in place of a storm factor's word), a storm nearby and any further hazard, then rain from the
 * wet advisory when no storm or rain glyph shows; the storm's cloud carries its rain.
 */
export function hazardItems(hour: Pick<HourAssessment, 'status' | 'limit' | 'hazards' | 'advisories'>): Item[] {
  const factor = hour.limit, hazard = hour.status === 'hazard', bolt = stormWord(boltLevel(hour));
  const named = hazard && bolt !== null && STORM_WORD_FACTORS.has(factor);
  const items: Item[] = hazard ? [{ glyph: (factor && HAZARD_GLYPH[factor]) || 'warn', word: named ? bolt : (factor && HAZARD_WORD[factor]) || 'Hazard' }] : [];
  const has = (glyph: GlyphId) => items.some(item => item.glyph === glyph);
  if (bolt && !named) items.push({ glyph: 'storm', word: bolt });
  for (const { id } of hour.hazards) {
    if (id === 'storm' || (hazard && id === factor) || (id === 'rain' && (bolt || factor === 'storm'))) continue;
    const item = id === 'storm-ring' ? { glyph: 'storm' as const, word: STORM_NEARBY } : { glyph: HAZARD_GLYPH[id], word: HAZARD_WORD[id] };
    if (!has(item.glyph)) items.push(item);
  }
  if (hour.advisories.includes('wet') && !has('rain') && !has('storm')) items.push({ glyph: 'rain', word: 'Precip' });
  return items;
}
export const hazardGlyphs = (hour: Pick<HourAssessment, 'status' | 'limit' | 'hazards' | 'advisories'>): GlyphId[] => hazardItems(hour).map(item => item.glyph);

/** An hour's marks on the card, the Clock and Glide: a hazard to fly in, a storm the card shows, or short of a full check. */
export function hourMarks(hour: HourAssessment) {
  const check = checkedHour(hour);
  return { warning: check === 'warning', unchecked: check !== 'clear',
    storm: hour.status !== 'hazard' && (hour.advisories.includes('storm-risk') || hazardGlyphs(hour).includes('storm')) };
}
