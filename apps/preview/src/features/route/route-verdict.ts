import { formatAltitude, type DisplayUnits } from '@av/client';
import { displayedWindSpeed, shownClearanceM, windSpeedUnitLabel } from '@av/contracts/units';
import { HAZARD_GLYPH, HAZARD_WORD } from '../point/hazard-items';
import type { GlyphId } from '../../ui/glyphs';
import { distanceText } from '../../ui/distance';
import type { Verdict } from '@av/client/route/reading';
import { roundShown } from './route-profile';

export const knownHazard = (v: Verdict | null) => v?.kind === 'hazard' || v?.kind === 'parent-hazard';

/** The head's badge for a verdict: a glyph, a figure where one helps, a tone, and the words for a screen reader. */
export function verdictBadge(verdict: Verdict, units: DisplayUnits): { glyph: GlyphId; figure: string | null; tone: string; label: string } {
  const altitude = (m: number) => formatAltitude(roundShown(m, units), units);
  switch (verdict.kind) {
    case 'hazard': {
      const factor = verdict.factor === 'unknown' ? null : verdict.factor;
      return { glyph: (factor && HAZARD_GLYPH[factor]) ?? 'warn', figure: null, tone: 'hazard', label: (factor && HAZARD_WORD[factor]) ?? 'Hazard' };
    }
    case 'parent-hazard': {
      const factor = verdict.factor === 'unknown' ? null : verdict.factor;
      const word = (factor && HAZARD_WORD[factor]) ?? 'Hazard';
      return { glyph: (factor && HAZARD_GLYPH[factor]) ?? 'warn', figure: verdict.model, tone: 'hazard', label: `${verdict.model} ${word}` };
    }
    case 'headwind': case 'crosswind': {
      const head = verdict.kind === 'headwind', speed = `${displayedWindSpeed(Math.abs(verdict.mps), units) ?? 0}`;
      return { glyph: 'wind-mini', figure: head ? `−${speed}` : speed, tone: 'warn', label: `${head ? 'Head' : 'Cross'}wind ${speed} ${windSpeedUnitLabel(units)} on leg ${verdict.leg + 1}` };
    }
    case 'nolift': return { glyph: 'climb', figure: '0', tone: 'muted', label: 'No lift' };
    case 'low': {
      if (verdict.clearanceM === null) return { glyph: 'ground', figure: null, tone: 'warn', label: 'Low ceiling' };
      const shown = shownClearanceM(verdict.clearanceM, units), figure = formatAltitude(shown, units).replace('-', '−');
      return shown < 0 ? { glyph: 'ground', figure, tone: 'below', label: `Ceiling ${formatAltitude(-shown, units)} below ground` }
        : { glyph: 'ground', figure, tone: 'warn', label: `Ceiling ${figure} above ground` };
    }
    case 'unstable': return { glyph: 'parcel', figure: null, tone: 'warn', label: verdict.advisory === 'storm-risk' ? 'Storm risk' : 'Unstable air' };
    case 'advisory': return verdict.factor === 'low-cloud'
      ? { glyph: 'clouds', figure: null, tone: 'warn', label: 'Low cloud' }
      : { glyph: HAZARD_GLYPH[verdict.factor], figure: null, tone: 'warn', label: HAZARD_WORD[verdict.factor] };
    case 'weak': return { glyph: 'climb', figure: null, tone: 'weak', label: 'Weak lift' };
    case 'none': return { glyph: 'info', figure: null, tone: 'muted', label: 'No forecast' };
    case 'partial': return { glyph: 'info', figure: distanceText(verdict.coveredM, units), tone: 'muted', label: `Covered ${distanceText(verdict.coveredM, units)}` };
    case 'unchecked': {
      const figure = verdict.m !== null ? altitude(verdict.m) : null;
      return { glyph: 'info', figure, tone: 'muted', label: figure ? `Incomplete · ${figure}` : 'Incomplete' };
    }
    case 'ceiling': return { glyph: verdict.cloudBase ? 'clouds' : 'lift', figure: altitude(verdict.m), tone: 'good', label: `${verdict.cloudBase ? 'Cloud base' : 'Top of lift'} ${altitude(verdict.m)}` };
  }
}
