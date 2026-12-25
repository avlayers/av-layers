/** The checks a forecast makes itself: storms around a place, air that can grow into them, wind above. One column of air does not show them. */
import { assessHour, type FrameSample, type HazardId, type HourAssessment, type PinnedBuild } from '@av/client';
import type { Hour, Risks } from '@av/sky';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import type { Pair } from './frames.ts';

/** Stars a day keeps, at most, where the energy for storms is what limits it. */
const LIMITED = 3;
/** null where the forecast could not check. */
function risksOf({
  hazards,
  cautions = [],
  advisories,
  stars,
  factor,
  hazardInputs,
  missing,
  lowCloud,
  rain
}: HourAssessment): Risks | null {
  if (!hazards.length && (factor === null || hazardInputs === 'missing' || missing.includes('wind-profile')))
    return null;
  const has = (...ids: readonly HazardId[]): boolean => hazards.some(({ id }) => ids.includes(id));
  const ring = has('storm-ring') ? 1 : 0;
  const strong = cautions.some(id => id !== 'gusts') ? 1 : 0;
  /* a fine grid calls it rain when a shower falls next door */
  const isBeside =
    has('rain') && !(rain.state === 'value' && rain.mmPerHour >= STAR_RATING_PARAMETERS.rainHazardMmPerHour);
  return {
    storm: has('storm', 'storm-nearby') ? 2 : ring,
    grows: advisories.includes('unstable') || (advisories.includes('storm-risk') && (stars ?? 5) <= LIMITED),
    showers: has('showers') || isBeside,
    wind: has('wind-low', 'wind-aloft') ? 2 : strong,
    lowCloud
  };
}
/** The rating of a frame. A hazard leaves no stars. */
export function starsIn({ layers }: Pick<FrameSample, 'layers'>): number | null {
  const rating = layers['star-rating'];
  if (rating?.status === 'hazard') return 0;
  return rating?.status === 'valid' ? rating.value : null;
}
/** Storms and showers stand for the time up to the next frame; strong wind, low cloud and what may grow for the nearest one. */
export function checksIn(
  { now, next }: Pair<Parameters<typeof assessHour>[0]>,
  build: PinnedBuild
): Pick<Hour, 'storm' | 'risks'> {
  const coming = assessHour(next, build);
  const { stormLevel } = coming;
  const risks = risksOf(coming);
  const here = now === next ? risks : risksOf(assessHour(now, build));
  return {
    storm: stormLevel.kind === 'level' ? stormLevel.level : null,
    risks: here && risks && { ...here, storm: risks.storm, showers: risks.showers }
  };
}
