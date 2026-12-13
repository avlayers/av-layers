import { STAR_FLAG_STORM, STAR_FLAG_WET, STORM_FACTORS, stormWord, type StarFactor } from '@av/client';
import type { GlyphId } from '../../ui/glyphs';

const STORM_NEARBY = 'Storm nearby';
/** Each hazard's own glyph, so a storm and wind aloft read apart at a glance: the route planner, the readout and the reticle. */
export const HAZARD_GLYPH: Partial<Record<StarFactor, GlyphId>> = {
  storm: 'storm', storms: 'storm', 'storm-nearby': 'storm', showers: 'rain', rain: 'rain', gusts: 'gust', 'wind-low': 'wind-low', 'wind-aloft': 'wind-aloft'
};
/** Star factors that are a hazard to fly in, as the card's short badge. */
export const HAZARD_WORD: Partial<Record<StarFactor, string>> = {
  storm: 'Storm', storms: 'Storm', 'storm-nearby': STORM_NEARBY, showers: 'Showers', rain: 'Rain', gusts: 'Gusts',
  'wind-low': 'Low-level wind', 'wind-aloft': 'Wind aloft', 'hazard-data-missing': 'No storm data'
};
const STORMY: ReadonlySet<StarFactor> = new Set(['storm', 'storms', 'storm-nearby', 'showers']);

/**
 * A cell's hazards, glyph and word: its hazard on a `hazard` cell, then a storm nearby and rain from the weather flags
 * when the hazard is not already one; the storm's cloud carries its rain. A rated cell shows only its flags.
 * `storm`, the cell's storm level (null on a build without it), makes one storm item: "Storm", or "Storm, model lightning"
 * at level 3, in place of a storm factor's word, or else after the hazard, standing for the storm nearby and the rain.
 */
export function hazardItems(factor: StarFactor | null, flags: number, hazard = true, storm: number | null = null): { glyph: GlyphId; word: string }[] {
  const bolt = stormWord(storm);
  const named = hazard && bolt !== null && STORM_FACTORS.has(factor);
  const items = hazard ? [{ glyph: (factor && HAZARD_GLYPH[factor]) || 'warn', word: named ? bolt : (factor && HAZARD_WORD[factor]) || 'Hazard' }] : [];
  const has = (glyph: GlyphId) => items.some(item => item.glyph === glyph);
  if (bolt && !named) items.push({ glyph: 'storm', word: bolt });
  else if (flags & STAR_FLAG_STORM && !(factor && STORMY.has(factor))) items.push({ glyph: 'storm', word: STORM_NEARBY });
  if (flags & STAR_FLAG_WET && !has('rain') && !has('storm')) items.push({ glyph: 'rain', word: 'Rain' });
  return items;
}
export const hazardGlyphs = (factor: StarFactor | null, flags: number, hazard = true, storm: number | null = null): GlyphId[] => hazardItems(factor, flags, hazard, storm).map(item => item.glyph);
