// An hour's temperature and cloud humidity by height, for its cloud layers.

import { WEATHER_DISPLAY } from '@av/contracts/weather';
import type { FieldNode, HourSampling, PublishedForecastHour } from './internal-meteo.ts';
import { effectiveCloudHumidityPercent } from '@av/thermodynamics';
import { finiteScalar } from './windgram-format.ts';

const SAMPLE_MATCH_EPSILON = 0.00001;
export const CLOUD_RH_THRESHOLD_PERCENT = WEATHER_DISPLAY.saturatedRhPercent;

/** The value at a height, linear between nodes; null outside them and in a gap. */
export function sampleHeight(nodes: readonly FieldNode[], heightM: number): number | null {
  const first = nodes[0], last = nodes.at(-1);
  if (!first || !last || heightM < first.altitudeM || heightM > last.altitudeM) return null;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i]!, b = nodes[i + 1];
    if (Math.abs(a.altitudeM - heightM) < SAMPLE_MATCH_EPSILON) return finiteScalar(a.value);
    if (b && heightM > a.altitudeM && heightM < b.altitudeM) return finiteScalar(a.value + (b.value - a.value) * (heightM - a.altitudeM) / (b.altitudeM - a.altitudeM));
  }
  return null;
}

type HeightGap = readonly [lower: number, upper: number];

/** Published levels retain their order when a height is missing. */
function profileHeightGaps(levels: PublishedForecastHour['levels']): HeightGap[] {
  const gaps: HeightGap[] = [];
  let lower = -Infinity, pending = false;
  for (const { heightM } of levels) {
    if (heightM === null) { pending = true; continue; }
    if (pending) gaps.push([lower, heightM]);
    lower = heightM;
    pending = false;
  }
  if (pending) gaps.push([lower, Infinity]);
  return gaps;
}

/** Keep known endpoints readable and block interpolation across a missing level. */
function withHeightGaps(nodes: FieldNode[], gaps: readonly HeightGap[]): FieldNode[] {
  if (!gaps.length) return nodes;
  const result: FieldNode[] = [];
  let gapIndex = 0;
  for (const [i, node] of nodes.entries()) {
    result.push(node);
    const next = nodes[i + 1];
    if (!next || next.altitudeM <= node.altitudeM) continue;
    while (gapIndex < gaps.length && gaps[gapIndex]![1] <= node.altitudeM) gapIndex++;
    if (gapIndex < gaps.length && gaps[gapIndex]![0] < next.altitudeM) {
      result.push({ altitudeM: (node.altitudeM + next.altitudeM) / 2, value: NaN });
    }
  }
  return result;
}

const memo = new WeakMap<PublishedForecastHour, HourSampling>();

/** The hour's levels above model ground and its 2 m values, by height. */
export function hourSampling(hour: PublishedForecastHour): HourSampling {
  const cached = memo.get(hour);
  if (cached) return cached;
  const floorM = hour.modelTerrainM, gaps = profileHeightGaps(hour.levels);
  const levels = hour.levels.filter(l => l.heightM !== null && (floorM === null || l.heightM > floorM));
  const column = (at: (level: PublishedForecastHour['levels'][number]) => number | null, at2m: number | null) => {
    const nodes = levels.map(l => ({ altitudeM: l.heightM!, value: finiteScalar(at(l)) ?? NaN }));
    if (floorM !== null) {
      const altitudeM = floorM + 2, surface = finiteScalar(at2m), level = nodes.find(node => node.altitudeM === altitudeM);
      if (!level) nodes.push({ altitudeM, value: surface ?? NaN });
      else if (surface !== null) level.value = surface;
    }
    return withHeightGaps(nodes.sort((a, b) => a.altitudeM - b.altitudeM), gaps);
  };
  const temperatureC = column(l => l.temperatureC, hour.surface.temperatureC), dewPointC = column(l => l.dewPointC, hour.surface.dewPointC);
  const sampled = { temperatureC, cloudHumidityPercent: temperatureC.map(({ altitudeM, value }, i) => ({ altitudeM, value: effectiveCloudHumidityPercent(value, dewPointC[i]!.value) })) };
  memo.set(hour, sampled);
  return sampled;
}

/** Height where the segment a→b crosses `target`, linearly. */
export const crossingHeight = (a: FieldNode, b: FieldNode, target: number) =>
  a.altitudeM + (b.altitudeM - a.altitudeM) * (target - a.value) / (b.value - a.value);
