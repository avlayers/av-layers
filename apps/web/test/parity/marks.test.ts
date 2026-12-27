/** Every warning that v1 shows for an hour has an effect on the verdict of v2, also if the values at the launch itself are fine. */
import { expect, it } from 'vitest';
import { assessHour, checkedHour, type PinnedBuild, type PointFrame } from '@av/client';
import { call, DEFAULT_LIMITS, facts } from '@av/pilot';
import { finishStarRating, rateStarColumn, starReasonCode } from '@av/soaring';
import { checksIn } from '../../../../packages/feed/src/live/risks.ts';
import { CLEAR, noon, slope } from '../../../../packages/pilot/test/noon.ts';
import { cautionItems, hazardItems } from '../../../preview/src/features/point/hazard-items';

const HOURS = 8000;
const build = {
  manifest: { descriptors: { layers: { 'star-rating': { methodId: 'native-star-rating-v19' } }, methods: {} } }
} as unknown as PinnedBuild;
let seed = 11;
function random(): number {
  seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
  return seed / 2_147_483_648;
}
const between = (low: number, high: number): number => low + (high - low) * random();
const maybe = <T>(share: number, one: T, other: T): T => (random() < share ? one : other);
const kmh = (most: number): number => between(0, most) / 3.6;
const cell = (value: number | null) => ({ status: value === null ? 'missing' : 'valid', value });

/** An hour at noon with lift, rated as by the server. Null without a rating. */
function served() {
  const ground = 500;
  const top = ground + between(800, 3500);
  const hasGap = maybe(0.1, true, false);
  const convectionResolving = maybe(0.5, true, false);
  const gust = maybe(0.05, null, between(5, 60) / 3.6);
  /* mostly weak winds, so that not every hour has a warning of the wind */
  const strong = maybe(0.2, 3, 1);
  const cape = maybe(0.05, null, between(0, 900));
  const column = {
    ...{ daylight: true, terrainM: ground, reliefM: between(0, 600), ridgeM: ground + between(0, 900) },
    ...{ thermalTopM: top, thermalVelocityMps: between(1.2, 3.5), thermalTopRhPercent: between(40, 90) },
    ...{ effectiveCloudLimitM: ground + between(700, 3000), surfaceLclM: top - between(-500, 500) },
    ...{ mixedLayerLclM: top - between(-500, 300), saturatedLayerM: null, surfacePressureHpa: 950 },
    ...{ wind10mMps: kmh(15), gust10mMps: gust, blMeanWindMps: kmh(20), crestWindMps: kmh(25), nearWindMps: kmh(25) },
    lowWindMps: hasGap && maybe(0.3, true, false) ? null : kmh(25 * strong),
    clearWindMps: hasGap ? null : kmh(30 * strong),
    clearHazardWindMps: hasGap ? null : kmh(35 * strong),
    ...{ capeJkg: cape, lowCloudPercent: between(0, 70) }
  } as Parameters<typeof rateStarColumn>[0];
  const model = { convectionResolving, climbScale: 1, capeFactor: 1, gustWindowH: 0, lowCloudTopHpa: 642 };
  const nearby = maybe(0.5, 0, between(0, 1.3));
  const storms = maybe<0 | 1 | 2>(0.9, 0, maybe(0.5, 1, 2));
  const rating = finishStarRating(rateStarColumn(column, model), nearby, storms);
  if (rating.status === 'unavailable') return null;
  const rain = convectionResolving ? 0 : nearby;
  const layers = {
    'star-rating': rating.status === 'hazard' ? { status: 'hazard', value: 0 } : cell(rating.stars),
    'star-rating-reason': cell(starReasonCode(rating)),
    ...{ 'wind-gust-10m': cell(gust), 'precip-rate': cell(rain), 'cape-jkg': cell(cape), 'storm-level': cell(0) }
  };
  return { frame: { layers } as unknown as PointFrame, gust, rain };
}
/** What v1 shows. Energy for storms has a mark in v1 whatever the stars, and in v2 up to three stars. */
function marksOf(frame: PointFrame): readonly string[] {
  const hour = assessHour(frame, build);
  return [
    ...[...hazardItems(hour), ...cautionItems(hour)].map(({ word }) => word),
    ...(hour.advisories.includes('storm-risk') && (hour.stars ?? 0) <= 3 ? ['Storm risk'] : []),
    ...(checkedHour(hour) === 'unknown' ? ['Incomplete checks'] : [])
  ];
}
it('have a verdict or an open check in v2', () => {
  const launch = slope();
  const lost = new Map<string, number>();
  const seen = new Set<string>();
  for (let i = 0; i < HOURS; i++) {
    const hour = served();
    const marks = hour ? marksOf(hour.frame) : [];
    if (!hour || !marks.length) continue;
    const { frame, gust, rain } = hour;
    const own = checksIn({ now: frame, next: frame }, build);
    const { verdict, soft } = call(facts(noon({ ...own, gust, rain }), launch), launch, DEFAULT_LIMITS, CLEAR);
    for (const mark of marks) seen.add(mark);
    if (verdict === 'ok' && !soft) lost.set(marks.join(' + '), (lost.get(marks.join(' + ')) ?? 0) + 1);
  }
  expect(Object.fromEntries(lost)).toEqual({});
  const expected = ['Gusts', 'Incomplete checks', 'Low-level wind', 'Precip', 'Showers', 'Storm nearby', 'Storm risk'];
  expect(expected.filter(mark => !seen.has(mark))).toEqual([]);
});
