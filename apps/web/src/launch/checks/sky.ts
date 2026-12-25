/** Cloud above launch, rain and storms, and the climb rate. */
import { checkOf, isWarning, type Check, type CheckId } from '@av/pilot';
import { isWet, shapes } from '@av/sky';
import { clamp, f } from '@av/sky/math';
import { clipShape, gradient, group, path, rect, type Stop } from '@av/sky/svg';
import { liftBlend } from '@av/tokens';
import type { Assessment } from '../../core/assessment.ts';
import { NO_BAR, skyOf, type Bar } from '../../core/bar.ts';
import { format, heightText } from '../../core/format.ts';
import { S } from '../../core/state.ts';
import { HOURS } from '../../core/time.ts';
import { limitLine } from '../../paint/chart.ts';
import { EDGE, GUTTER } from '../../paint/sheet.ts';
import { weather } from '../../paint/weather.ts';
import { dot, PASSED, UNKNOWN, unknownHours, type Day, type Row, type Value } from './row.ts';

/** Whether the forecast has what a check needs. */
const isChecked = ({ call }: Assessment, ids: readonly CheckId[]): boolean =>
  (checkOf(call, ids) ?? 'unknown') !== 'unknown';

const CLOUD: readonly CheckId[] = ['cloud'];
/** Heights of the row around the launch, m. */
const BELOW = 450;
const ABOVE = 1500;
const cloudCheckOf = ({ call }: Assessment): Check | undefined => call.checks.find(({ id }) => id === 'cloud');
/** The clouds of an hour around the launch. The one that decides the check has its colour. */
function cloudsIn(assessment: Assessment, x: number, wide: number, yAt: (z: number) => number): string {
  const { air } = assessment.facts ?? {};
  const { verdict, z } = cloudCheckOf(assessment) ?? {};
  if (!air) return '';
  const { fog, layers, thermalCloud } = air;
  const failed = isWarning(verdict) ? verdict : null;
  const layer = (lo: number, hi: number, cover: number): string => {
    const top = yAt(hi);
    const box = { x: x - wide / 2, y: top, width: wide + 0.4, height: Math.max(3, yAt(lo) - top) };
    return rect('cloud-cover', box, { cover, verdict: z === lo || z === hi ? failed : null });
  };
  const size = clamp((thermalCloud?.cover ?? 0) * 1.5);
  const cumulus = thermalCloud ? shapes.cloud(x, yAt(thermalCloud.lo), 12 + 9 * size, 6 + 5 * size, { seed: x }) : '';
  return (
    (fog === null ? '' : layer(-Infinity, fog, 1)) +
    layers.map(({ lo, hi, cover }) => layer(lo, hi, cover)).join('') +
    group('check-cloud', cumulus, { verdict: z === thermalCloud?.lo ? failed : null })
  );
}
export function cloudRow(day: Day): Row {
  const { spot, assessments, here, w, hours } = day;
  const high = 48;
  const share = (z: number): number => clamp((z - spot.alt + BELOW) / (ABOVE + BELOW));
  const { verdict, z = null } = cloudCheckOf(here) ?? {};
  const base = z === null ? null : { text: heightText(z, spot) };
  return {
    high,
    icon: 'cloud',
    name: 'Cloud above launch',
    ids: CLOUD,
    value: base ?? (verdict === 'ok' ? PASSED : UNKNOWN),
    draw(y) {
      const yAt = (height: number): number => y + high - share(height) * (high - 12);
      const ground = yAt(spot.alt);
      return (
        assessments.map((assessment, i) => cloudsIn(assessment, hours.at(HOURS[i]!), hours.wide, yAt)).join('') +
        unknownHours(day, y + high, assessment => isChecked(assessment, CLOUD)) +
        path('launch-level', `M${GUTTER} ${f(ground)}H${w - EDGE}`) +
        shapes.launchDot(GUTTER, ground, 4.2)
      );
    }
  };
}

const WET: readonly CheckId[] = ['storm', 'rain'];
const hasStorm = ({ call }: Assessment): boolean => isWarning(checkOf(call, ['storm']));
function rainValue({ call, facts }: Assessment): Value {
  const rain = facts?.rain ?? null;
  const verdict = checkOf(call, WET);
  if (isWarning(checkOf(call, ['storm']))) return { icon: 'storm', said: 'storm' };
  if (isWet(rain)) return { text: rain.toFixed(1) };
  if (isWarning(verdict)) return { icon: 'rain', said: 'rain' };
  return verdict === 'ok' ? PASSED : UNKNOWN;
}
export function rainRow(day: Day): Row {
  const { assessments, here, hours } = day;
  const high = 22;
  const wet = assessments.map(({ facts }): Bar => {
    const sky = skyOf(facts);
    return { ...NO_BAR, sky: sky >= 2 ? sky : 0 };
  });
  /* a possible storm has a hollow bolt, a forecast one is in the clouds of the row */
  const hour = (assessment: Assessment, i: number, y: number): string => {
    const x = hours.at(HOURS[i]!);
    if (hasStorm(assessment) && wet[i]!.sky !== 3) return shapes.bolt(x, y + 11, 0.8, true);
    return wet[i]!.sky || !isChecked(assessment, WET) ? '' : dot(x, y);
  };
  return {
    high,
    icon: 'rain',
    name: 'Rain and storms',
    ids: WET,
    value: rainValue(here),
    draw: y =>
      weather(wet, GUTTER, hours.wide, y, y + high + 1, true) +
      assessments.map((assessment, i) => hour(assessment, i, y)).join('') +
      unknownHours(day, y + high, assessment => isChecked(assessment, WET))
  };
}

const CLIMB: readonly CheckId[] = ['lift'];
/** Climb rate at the upper edge of the row, and the least one that is shown, m/s. */
const STRONGEST = 3.7;
const WEAKEST = 0.2;
export function climbRow(day: Day): Row {
  const { spot, assessments, here, w, hours } = day;
  const high = 48;
  const limit = S.limits.climb;
  const id = `climb-${spot.id.replace(/\W/g, '')}`;
  const climbs = assessments.map(({ facts }) => facts?.climb ?? 0);
  const climbText = (climb: number | null | undefined): string => {
    if (climb == null) return '?';
    return climb < WEAKEST ? '0' : format().climb(climb);
  };
  return {
    high,
    icon: 'lift',
    name: 'Climb rate',
    legend: 'Dotted: your limit',
    ids: CLIMB,
    value: { text: climbText(here.facts?.climb) },
    draw(y) {
      const ground = y + high;
      const points = climbs.map((climb, i): shapes.Pt => [
        hours.at(HOURS[i]!),
        ground - (climb < WEAKEST ? 0 : clamp(climb / STRONGEST)) * high
      ]);
      const stops = climbs.map((climb, i): Stop => ['lift', (i + 0.5) / HOURS.length, liftBlend(climb)]);
      const hill = `${shapes.through(points)}V${f(ground)}H${f(points[0]![0])}Z`;
      return (
        gradient(id, stops, { x1: GUTTER, x2: w - EDGE }) +
        clipShape(`${id}-row`, rect('', { y: y - 2, width: w, height: high + 2 })) +
        path('', hill, { fill: id, clip: `${id}-row` }) +
        unknownHours(day, ground, assessment => isChecked(assessment, CLIMB)) +
        (limit < STRONGEST ? limitLine(ground - (limit / STRONGEST) * high, w) : '')
      );
    }
  };
}
