import { boltLevel, checkedHour, STORM_WORD_FACTORS, stormWord, type HazardId, type HourAssessment, type StarFactor } from '@av/client';
import type { GlyphId } from '../../ui/glyphs';

const STORM_NEARBY = 'Storm nearby';
/** A hazard named by its factor: each has its own glyph and word, so a new hazard id fails to compile until it has both. */
type FactorHazard = Exclude<HazardId, 'storm' | 'storm-ring'>;
/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance: the route planner, the readout and the reticle. */
export const HAZARD_GLYPH: Record<FactorHazard, GlyphId> & Partial<Record<StarFactor, GlyphId>> = {
  storm: 'storm', storms: 'storm', 'storm-nearby': 'storm', showers: 'rain', rain: 'rain', gusts: 'gust', 'wind-low': 'wind-low', 'wind-aloft': 'wind-aloft'
};
/** Star factors that are a hazard to fly in, as the card's short badge. */
export const HAZARD_WORD: Record<FactorHazard | 'hazard-data-missing', string> & Partial<Record<StarFactor, string>> = {
  storm: 'Storm', storms: 'Storm', 'storm-nearby': STORM_NEARBY, showers: 'Showers', rain: 'Precip', gusts: 'Gusts',
  'wind-low': 'Low-level wind', 'wind-aloft': 'Wind aloft', 'hazard-data-missing': 'Missing data'
};
/** A hazard's word; one without a word of its own, or with an unreadable reason, is `Hazard`. */
export const hazardWord = (factor: StarFactor | 'unknown' | null): string => (factor && factor !== 'unknown' && HAZARD_WORD[factor]) || 'Hazard';

type Item = { glyph: GlyphId; word: string };

/**
 * An hour's hazards (`assessHour`), glyph and word: a hazard hour's factor first, then the bolt ("Storm", or "Storm, model
 * lightning" at level 3, in place of a storm factor's word), a storm nearby and any further hazard, then rain from the
 * wet advisory when no storm or rain glyph shows; the storm's cloud carries its rain.
 */
export function hazardItems(hour: Pick<HourAssessment, 'status' | 'limit' | 'hazards' | 'advisories'>): Item[] {
  const factor = hour.limit, hazard = hour.status === 'hazard', bolt = stormWord(boltLevel(hour));
  const named = hazard && bolt !== null && STORM_WORD_FACTORS.has(factor);
  const items: Item[] = hazard ? [{ glyph: (factor && HAZARD_GLYPH[factor]) || 'warn', word: named ? bolt : hazardWord(factor) }] : [];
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

/** Sub-hazard wind and gust cautions (`assessHour.cautions`) rendered as tinted caution badges on non-hazard hours. */
export const cautionItems = (hour: Pick<HourAssessment, 'cautions'>): Item[] =>
  (hour.cautions ?? []).map(id => ({ glyph: HAZARD_GLYPH[id], word: HAZARD_WORD[id] }));

/** An hour's marks on the card, the Clock and Glide: a hazard to fly in, a wind/gust caution, a storm the card shows, or short of a full check. */
export function hourMarks(hour: HourAssessment): { warning: boolean; unchecked: boolean; caution?: HourAssessment['cautions'] extends readonly (infer C)[] | undefined ? C : never; storm: boolean } {
  const check = checkedHour(hour), caution = hour.status !== 'hazard' ? hour.cautions?.[0] : undefined;
  return { warning: check === 'warning', unchecked: check !== 'clear',
    ...(caution ? { caution } : {}),
    storm: hour.status !== 'hazard' && (hour.advisories.includes('storm-risk') || hazardGlyphs(hour).includes('storm')) };
}
