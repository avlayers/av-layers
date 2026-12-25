/** The hazard checks of the forecast: thunderstorms nearby, conditions for thunderstorms, and wind above. A single column of air does not show them. */
import { assessHour, type HazardId, type HourAssessment, type PinnedBuild } from '@av/client';
import type { Hour, Risks } from '@av/sky';
import { STAR_RATING_PARAMETERS } from '@av/soaring';
import type { Pair } from './frames.ts';

/** Greatest star rating of a day whose storm energy is the limit. */
const LIMITED = 3;
/** Null if the forecast could not check it. */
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
  /* a fine grid reports rain for a shower in a neighbouring cell */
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
/** Thunderstorms and showers count until the next frame, everything else at the nearest frame. An hour with a hazard has no stars. */
export function checksIn(
  { now, next }: Pair<Parameters<typeof assessHour>[0]>,
  build: PinnedBuild
): Pick<Hour, 'storm' | 'risks' | 'stars'> {
  const later = assessHour(next, build);
  const here = now === next ? later : assessHour(now, build);
  const { stormLevel } = later;
  const [risks, laterRisks] = [risksOf(here), risksOf(later)];
  return {
    storm: stormLevel.kind === 'level' ? stormLevel.level : null,
    risks: risks && laterRisks && { ...risks, storm: laterRisks.storm, showers: laterRisks.showers },
    stars: here.status === 'hazard' ? 0 : here.stars
  };
}
