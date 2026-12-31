/** The warnings of the forecast: thunderstorms and showers nearby, gusts and strong wind above. A single column of air does not show them. */
import { assessHour, type CautionId, type HazardId, type HourAssessment, type PinnedBuild } from '@av/client';
import type { Hour, Risks } from '@av/sky';
import { MAX_STARS, STAR_GUST_ANCHORS, STAR_RATING_PARAMETERS } from '@av/soaring/parameters';
import type { Pair } from './frames.ts';

/** Greatest star rating of a day whose storm energy is the limit. */
const LIMITED = 3;
/** Gusts from which the forecast warns, km/h. */
const [, , [STRONG_GUST]] = STAR_GUST_ANCHORS;

type Part = 'storm' | 'showers' | 'gust' | 'wind';
type Warning = readonly [part: Part, level: 1 | 2];
const HAZARDS: Readonly<Record<HazardId, Warning>> = {
  storm: ['storm', 2],
  'storm-nearby': ['storm', 2],
  'storm-ring': ['storm', 1],
  showers: ['showers', 2],
  rain: ['showers', 2],
  gusts: ['gust', 2],
  'wind-low': ['wind', 2],
  'wind-aloft': ['wind', 2]
};
const CAUTIONS: Readonly<Record<CautionId, Warning>> = {
  gusts: ['gust', 1],
  'wind-low': ['wind', 1],
  'wind-aloft': ['wind', 1]
};
/**
 * The warnings that the values at the place do not show. The forecast makes them for the nearest grid cell, while rain and gusts at the
 * place are interpolated between cells.
 */
function warningsOf({ hazards, cautions = [], advisories, rain, gust }: HourAssessment): readonly Warning[] {
  const isRainHere = rain.state === 'value' && rain.mmPerHour >= STAR_RATING_PARAMETERS.rainHazardMmPerHour;
  const isGustHere = gust.state === 'value' && gust.kmh >= STRONG_GUST;
  return [
    ...hazards.filter(({ id }) => id !== 'rain' || !isRainHere).map(({ id }) => HAZARDS[id]),
    ...cautions.filter(id => id !== 'gusts' || !isGustHere).map(id => CAUTIONS[id]),
    ...(advisories.includes('wet') ? [['showers', 1] as const] : [])
  ];
}
/** Null without a rating. */
function risksOf(assessment: HourAssessment): Risks | null {
  const { advisories, stars, factor, hazardInputs, boundaryIncomplete, lowCloud, missing } = assessment;
  const warnings = warningsOf(assessment);
  if (factor === null && !warnings.length) return null;
  const levelOf = (part: Part): 0 | 1 | 2 =>
    warnings.reduce<0 | 1 | 2>((most, [to, level]) => (to === part && level > most ? level : most), 0);
  /* at the edge of the grid a part of the area around is not checked */
  const isComplete =
    factor !== null && factor !== 'hazard-data-missing' && hazardInputs !== 'missing' && !boundaryIncomplete;
  return {
    storm: levelOf('storm') || (isComplete ? 0 : null),
    grows: advisories.includes('unstable') || (advisories.includes('storm-risk') && (stars ?? MAX_STARS) <= LIMITED),
    showers: levelOf('showers'),
    gust: levelOf('gust'),
    wind: levelOf('wind') || (missing.includes('wind-profile') ? null : 0),
    lowCloud
  };
}
const NONE: Risks = { storm: null, grows: false, showers: 0, gust: 0, wind: null, lowCloud: false };
/**
 * Thunderstorms, showers and gusts count until the next frame, everything else at the nearest frame. Without a rating of the next frame
 * those of the nearest one stay, because nobody knows that they have passed. An hour with a hazard has no stars.
 */
export function checksIn(
  { now, next }: Pair<Parameters<typeof assessHour>[0]>,
  build: PinnedBuild
): Pick<Hour, 'storm' | 'risks' | 'stars'> {
  const later = assessHour(next, build);
  const here = now === next ? later : assessHour(now, build);
  const { stormLevel } = later;
  const [risks, until] = [risksOf(here), risksOf(later)];
  const { storm, showers, gust } = until ?? { ...(risks ?? NONE), storm: risks?.storm || null };
  return {
    storm: stormLevel.kind === 'level' ? stormLevel.level : null,
    risks: (risks || until) && { ...(risks ?? NONE), storm, showers, gust },
    stars: here.status === 'hazard' ? 0 : here.stars
  };
}
