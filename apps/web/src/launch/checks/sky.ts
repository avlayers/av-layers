/** Cloud above launch, visibility, rain and storms, and the climb rate. */
import { checkOf, isWarning, REASONS, type CheckId } from '@av/pilot';
import { isWet, shapes, UNKNOWN } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { clipShape, gradient, group, path, rect, type Stop } from '@av/sky/svg';
import { liftBlend } from '@av/tokens';
import { iconAt } from '@av/ui';
import type { Assessment } from '../../core/assessment.ts';
import { NO_BAR, skyOf, type Bar } from '../../core/bar.ts';
import { format, heightText } from '../../core/format.ts';
import { limitsNow } from '../../core/limits.ts';
import { dayHours } from '../../core/time.ts';
import { limitLine } from '../../paint/chart.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { weather } from '../../paint/weather.ts';
import { dot, failedRow, PASSED, NOT_KNOWN, unknownHours, type MakeRow, type Value } from './row.ts';

/** Whether the forecast has what a check needs. */
const isChecked = ({ call }: Assessment, ids: readonly CheckId[]): boolean =>
  (checkOf(call, ids)?.verdict ?? 'unknown') !== 'unknown';

/** Heights of the row around the launch, m. */
const BELOW = 450;
const ABOVE = 1500;
/** The clouds of an hour around the launch. The one that decides the check has its colour. */
function cloudsIn(
  assessment: Assessment,
  ids: readonly CheckId[],
  x: number,
  wide: number,
  yAt: (z: number) => number
): string {
  const { air } = assessment.facts ?? {};
  const { verdict, value } = checkOf(assessment.call, ids) ?? {};
  if (!air) return '';
  const { fog, layers, thermalCloud } = air;
  const failed = isWarning(verdict) ? verdict : null;
  const layer = (lo: number, hi: number, cover: number): string => {
    const top = yAt(hi);
    const box = { x: x - wide / 2, y: top, width: wide + 0.4, height: Math.max(3, yAt(lo) - top) };
    return rect('cloud-cover', box, { cover, verdict: value === lo || value === hi ? failed : null });
  };
  const size = clamp((thermalCloud?.cover ?? 0) * 1.5);
  const cumulus = thermalCloud ? shapes.cloud(x, yAt(thermalCloud.lo), 12 + 9 * size, 6 + 5 * size, { seed: x }) : '';
  return (
    (fog === null ? '' : layer(-Infinity, fog, 1)) +
    layers.map(({ lo, hi, cover }) => layer(lo, hi, cover)).join('') +
    group('check-cloud', cumulus, { verdict: value !== undefined && value === thermalCloud?.lo ? failed : null })
  );
}
export const cloudRow: MakeRow = (day, ids) => {
  const { spot, assessments, here, w, hours } = day;
  const high = 48;
  const share = (z: number): number => clamp((z - spot.alt + BELOW) / (ABOVE + BELOW));
  const { verdict, reason, value } = checkOf(here.call, ids) ?? {};
  const known = value === undefined ? null : { text: heightText(value, spot) };
  /* above a layer and in fog the top decides */
  const isTop = reason === 'over-cloud' || (value !== undefined && value === here.facts?.air.fog);
  return {
    high,
    icon: 'cloud',
    name: isTop ? 'Cloud top' : 'Cloud base',
    value: known ?? (verdict === 'ok' ? PASSED : NOT_KNOWN),
    draw(y) {
      const yAt = (height: number): number => y + high - share(height) * (high - 12);
      const ground = yAt(spot.alt);
      return (
        assessments.map((assessment, i) => cloudsIn(assessment, ids, hours.nth(i), hours.wide, yAt)).join('') +
        unknownHours(day, y + high, assessment => isChecked(assessment, ids)) +
        path('launch-level', `M${GUTTER} ${f(ground)}H${w - EDGE}`) +
        shapes.launchDot(GUTTER, ground, 4.2)
      );
    }
  };
};

/** Only for a day with poor visibility. */
export const sightRow: MakeRow = (day, ids) => {
  const { sight, units } = format();
  const { value } = checkOf(day.here.call, ids) ?? {};
  return failedRow(day, ids, {
    icon: 'haze',
    name: `Visibility near the ground, ${units.distance}`,
    value: value === undefined ? NOT_KNOWN : { text: sight(value) }
  });
};

/** `sky` of an hour with a storm. */
const STORM = 3;
const hasStorm = ({ call }: Assessment): boolean => isWarning(checkOf(call, ['storm'])?.verdict);
function rainValue(assessment: Assessment, ids: readonly CheckId[]): Value {
  const rain = assessment.facts?.rain ?? null;
  const verdict = checkOf(assessment.call, ids)?.verdict;
  if (hasStorm(assessment)) return { icon: 'storm', said: 'storm' };
  if (isWet(rain)) return { text: rain.toFixed(1) };
  if (isWarning(verdict)) return { icon: 'rain', said: 'rain' };
  return verdict === 'ok' ? PASSED : NOT_KNOWN;
}
export const rainRow: MakeRow = (day, ids) => {
  const { assessments, here, hours } = day;
  const high = 22;
  const wet = assessments.map(({ facts }): Bar => {
    const sky = skyOf(facts);
    return { ...NO_BAR, sky: sky >= 2 ? sky : 0 };
  });
  const hour = (assessment: Assessment, i: number, y: number): string => {
    const x = hours.nth(i);
    const { verdict, reason } = checkOf(assessment.call, ['storm']) ?? {};
    /* a forecast storm is in the clouds of the row, a nearby or possible one has a sign */
    if (reason && isWarning(verdict) && wet[i]!.sky !== STORM)
      return iconAt(REASONS[reason].icon, x, y + 11, 'xs', { verdict, on: 'sky' });
    return wet[i]!.sky || !isChecked(assessment, ids) ? '' : dot(x, y);
  };
  return {
    high,
    icon: 'rain',
    name: 'Rain and storms',
    value: rainValue(here, ids),
    draw: y =>
      weather(wet, GUTTER, hours.wide, y, y + high + 1, true) +
      assessments.map((assessment, i) => hour(assessment, i, y)).join('') +
      unknownHours(day, y + high, assessment => isChecked(assessment, ids))
  };
};

/** Climb rate at the upper edge of the row, and the least one that is shown, m/s. */
const STRONGEST = 3.7;
const WEAKEST = 0.2;
export const climbRow: MakeRow = (day, ids) => {
  const { spot, assessments, here, w, hours } = day;
  const high = 48;
  const limit = limitsNow().climb;
  const id = `climb-${spot.id.replace(/\W/g, '')}`;
  const climbs = assessments.map(({ facts }) => facts?.climb ?? 0);
  const climbText = (climb: number | null | undefined): string => {
    if (climb == null) return UNKNOWN;
    return climb < WEAKEST ? '0' : format().climb(climb);
  };
  return {
    high,
    icon: 'lift',
    name: 'Climb rate',
    legend: 'Dotted: your limit',
    value: { text: climbText(here.facts?.climb) },
    draw(y) {
      const ground = y + high;
      const points = climbs.map((climb, i): shapes.Pt => [
        hours.nth(i),
        ground - (climb < WEAKEST ? 0 : clamp(climb / STRONGEST)) * high
      ]);
      const stops = climbs.map((climb, i): Stop => ['lift', (i + 0.5) / dayHours().length, liftBlend(climb)]);
      const hill = `${shapes.through(points)}V${f(ground)}H${f(points[0]![0])}Z`;
      return (
        gradient(id, stops, { x1: GUTTER, x2: w - EDGE }) +
        clipShape(`${id}-row`, rect('', { y: y - 2, width: w, height: high + 2 })) +
        path('', hill, { fill: id, clip: `${id}-row` }) +
        unknownHours(day, ground, assessment => isChecked(assessment, ids)) +
        (limit < STRONGEST ? limitLine(ground - (limit / STRONGEST) * high, w) : '')
      );
    }
  };
};
