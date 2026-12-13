// Physical column sampling, interval lapse-rate reconstruction, and moist-layer
// detection for Windgram charts.

import {
  lapseRateCPer1000Ft,
  type FieldNode,
  type HourSampling,
  type PublishedForecastHour as ProfileHour,
} from './internal-meteo.ts';
import {
  effectiveCloudHumidityPercent,
  relativeHumidityFromTempAndDewpointPercent,
} from '@av/thermodynamics';
import { finiteScalar } from './windgram-format.ts';

export type Point = { x: number; y: number };
export const CLOUD_RH_THRESHOLD_PERCENT = 94;

const round = (n: number) => Math.round(n * 100) / 100;

/** Linear interpolation in physical height. Gaps block interpolation across missing levels. */
export function sampleHeight(nodes: readonly FieldNode[], heightM: number): number | null {
  return sampleField(nodes, heightM, 'altitudeM');
}

/** Interpolate an ordered field along its declared axis, preserving gaps. */
export function sampleField<Axis extends string>(nodes: readonly (Record<Axis, number> & { value: number })[], position: number, axis: Axis): number | null {
  if (!nodes.length || position < nodes[0][axis] || position > nodes[nodes.length - 1][axis]) return null;
  for (let i = 0; i < nodes.length; i++) {
    const a = nodes[i];
    if (Math.abs(a[axis] - position) < 0.00001) {
      if (Number.isFinite(a.value)) return a.value;
      const next = nodes[i + 1];
      if (next && Math.abs(next[axis] - position) < 0.00001 && Number.isFinite(next.value)) return next.value;
      return null;
    }
    const b = nodes[i + 1];
    if (b && position > a[axis] && position < b[axis]) {
      if (!Number.isFinite(a.value) || !Number.isFinite(b.value)) return null;
      return a.value + (b.value - a.value) * (position - a[axis]) / (b[axis] - a[axis]);
    }
  }
  return null;
}

type HeightGap = readonly [lower: number, upper: number];

/** Published levels retain their order when a height is missing. */
export function profileHeightGaps(levels: ProfileHour['levels']): HeightGap[] {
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
export function withHeightGaps<T extends { altitudeM: number }>(nodes: T[], gaps: readonly HeightGap[], missing: (heightM: number) => T): T[] {
  if (!gaps.length) return nodes;
  const result: T[] = [];
  let gapIndex = 0;
  for (const [i, node] of nodes.entries()) {
    result.push(node);
    const next = nodes[i + 1];
    if (!next || next.altitudeM <= node.altitudeM) continue;
    while (gapIndex < gaps.length && gaps[gapIndex][1] <= node.altitudeM) gapIndex++;
    if (gapIndex < gaps.length && gaps[gapIndex][0] < next.altitudeM) {
      result.push(missing((node.altitudeM + next.altitudeM) / 2));
    }
  }
  return result;
}

const hourSamplingMemo = new WeakMap<ProfileHour, HourSampling>();
const levelsSamplingMemo = new WeakMap<
  ProfileHour['levels'],
  {
    modelTerrainM: number | null;
    tempC: number | null;
    tdC: number | null;
    u10: number | null;
    v10: number | null;
    sampling: HourSampling;
  }
>();

export function hourSampling(hour: ProfileHour): HourSampling {
  const cached = hourSamplingMemo.get(hour);
  if (cached) return cached;
  const floorM = hour.modelTerrainM;
  const sfcTemp = finiteScalar(hour.surface.temperatureC);
  const sfcTd = finiteScalar(hour.surface.dewPointC);
  const u10 = finiteScalar(hour.surface.windU);
  const v10 = finiteScalar(hour.surface.windV);
  if (hour.levels.length > 0) {
    const byLevels = levelsSamplingMemo.get(hour.levels);
    if (
      byLevels &&
      byLevels.sampling.validAt === hour.validAt &&
      byLevels.modelTerrainM === floorM &&
      byLevels.tempC === sfcTemp &&
      byLevels.tdC === sfcTd &&
      byLevels.u10 === u10 &&
      byLevels.v10 === v10
    ) {
      hourSamplingMemo.set(hour, byLevels.sampling);
      return byLevels.sampling;
    }
  }
  const levels = hour.levels.filter(l => l.heightM !== null && (floorM === null || l.heightM > floorM));
  const gaps = profileHeightGaps(hour.levels);
  const missingValue = (altitudeM: number) => ({ altitudeM, value: NaN });
  const interpretedLevels = levels.map(l => {
    return {
      altitudeM: finiteScalar(l.heightM)!,
      temperatureC: finiteScalar(l.temperatureC) ?? NaN,
      dewPointC: finiteScalar(l.dewPointC) ?? NaN,
    };
  });
  const anchorNodes = (values: { altitudeM: number; value: number }[], surfaceVal: number | null) => {
    if (floorM !== null) {
      const height = floorM + 2;
      const sameHeight = values.find(node => node.altitudeM === height);
      if (!sameHeight) values.push({ altitudeM: height, value: surfaceVal ?? NaN });
      else if (surfaceVal !== null) sameHeight.value = surfaceVal;
    }
    return withHeightGaps(values.sort((a, b) => a.altitudeM - b.altitudeM), gaps, missingValue);
  };
  const temperatureC = anchorNodes(
    interpretedLevels.map(l => ({ altitudeM: l.altitudeM, value: l.temperatureC })),
    sfcTemp,
  );
  const dewPointC = anchorNodes(
    interpretedLevels.map(l => ({ altitudeM: l.altitudeM, value: l.dewPointC })),
    sfcTd,
  );
  const wind = (u: number | null, v: number | null) => {
    return u === null || v === null ? { uMps: NaN, vMps: NaN } : { uMps: u, vMps: v };
  };
  const surface = hour.surface;
  // ICON's lowest native level sits at the 10 m wind's height: the 10 m wind is read there, or the level when it has none
  // (the map's wind keeps the level; the two differ by about 0.1 m/s at most).
  const wind10 = floorM === null ? null : { altitudeM: floorM + 10, ...wind(surface.windU, surface.windV) };
  const nativeWinds = levels.map((l) => ({ altitudeM: finiteScalar(l.heightM)!, ...wind(l.uWindMps, l.vWindMps) }));
  const at10 = (node: { altitudeM: number }) => node.altitudeM === wind10?.altitudeM;
  const known10 = wind10 !== null && Number.isFinite(wind10.uMps);
  const winds = withHeightGaps([
    ...(wind10 && (known10 || !nativeWinds.some(at10)) ? [wind10] : []),
    ...(known10 ? nativeWinds.filter(node => !at10(node)) : nativeWinds),
  ].sort((a, b) => a.altitudeM - b.altitudeM), gaps, altitudeM => ({ altitudeM, uMps: NaN, vMps: NaN }));
  // A guard (/profile rejects repeated heights): levels at one height leave the surrounding interpolation unavailable.
  for (let i = 0; i < winds.length; i++) {
    if ((i > 0 && winds[i - 1].altitudeM === winds[i].altitudeM) || winds[i + 1]?.altitudeM === winds[i].altitudeM) {
      winds[i].uMps = NaN;
      winds[i].vMps = NaN;
    }
  }
  // Represent temperature gradients as interval quantities, constant within each source interval.
  // Use a tiny step epsilon before interior upper endpoints so interval transitions stay sharp.
  const lastIdx = temperatureC.length - 2;
  const lapseCPer1000Ft = temperatureC.slice(0, -1).flatMap((a, i) => {
    const b = temperatureC[i + 1];
    if (!b) return [];
    const value =
      Number.isFinite(a.value) && Number.isFinite(b.value)
        ? lapseRateCPer1000Ft({ heightM: a.altitudeM, temperatureC: a.value }, { heightM: b.altitudeM, temperatureC: b.value }) ?? NaN
        : NaN;
    const upperAlt = i < lastIdx && b.altitudeM - a.altitudeM > 0.02 ? b.altitudeM - 0.01 : b.altitudeM;
    return [{ altitudeM: a.altitudeM, value }, { altitudeM: upperAlt, value }];
  });
  const sampled: HourSampling = {
    validAt: hour.validAt,
    temperatureC,
    dewPointC,
    lapseCPer1000Ft,
    relativeHumidityPercent: temperatureC.map((p, i) => ({
      altitudeM: p.altitudeM,
      value: relativeHumidityFromTempAndDewpointPercent(p.value, dewPointC[i].value),
    })),
    cloudHumidityPercent: temperatureC.map((p, i) => ({
      altitudeM: p.altitudeM,
      value: effectiveCloudHumidityPercent(p.value, dewPointC[i].value),
    })),
    windU: winds.map(p => ({ altitudeM: p.altitudeM, value: p.uMps })),
    windV: winds.map(p => ({ altitudeM: p.altitudeM, value: p.vMps })),
    verticalVelocityPaS: withHeightGaps(levels.map((l) => ({
      altitudeM: finiteScalar(l.heightM)!,
      value: l.omegaPaS ?? NaN,
    })), gaps, missingValue),
  };
  hourSamplingMemo.set(hour, sampled);
  if (hour.levels.length > 0) {
    levelsSamplingMemo.set(hour.levels, {
      modelTerrainM: floorM,
      tempC: sfcTemp,
      tdC: sfcTd,
      u10,
      v10,
      sampling: sampled,
    });
  }
  return sampled;
}

/** Reconstruct the colour field from interval centres. Source lapse rates stay
 * layer averages; this interpolation is only for drawing. Keep the edge of
 * each valid run, and pin zero crossings to the source inversion boundaries.
 */
export function stabilityDisplayNodes(intervals: readonly FieldNode[]): FieldNode[] {
  const nodes: FieldNode[] = [];
  for (let i = 0; i + 1 < intervals.length; i += 2) {
    const { altitudeM: base, value } = intervals[i];
    const upper = intervals[i + 2]?.altitudeM ?? intervals[i + 1].altitudeM;
    if (!Number.isFinite(value)) {
      nodes.push({ altitudeM: base, value: NaN }, { altitudeM: upper, value: NaN });
      continue;
    }
    const previous = intervals[i - 2]?.value, next = intervals[i + 2]?.value;
    if (!Number.isFinite(previous)) nodes.push({ altitudeM: base, value });
    else if (previous * value <= 0 && previous !== value) nodes.push({ altitudeM: base, value: 0 });
    nodes.push({ altitudeM: (base + upper) / 2, value });
    if (!Number.isFinite(next)) nodes.push({ altitudeM: upper, value });
  }
  return nodes;
}

/** Height where the segment a→b crosses `target`, linearly. */
export const crossingHeight = (a: FieldNode, b: FieldNode, target: number) =>
  a.altitudeM + (b.altitudeM - a.altitudeM) * (target - a.value) / (b.value - a.value);

/** All crossing branches, including an inversion's second crossing. */
export function crossings(nodes: readonly FieldNode[], target: number): number[] {
  const heights: number[] = [];
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1], b = nodes[i];
    if (!Number.isFinite(a.value) || !Number.isFinite(b.value) || a.value === b.value) continue;
    if (target < Math.min(a.value, b.value) || target > Math.max(a.value, b.value)) continue;
    const z = crossingHeight(a, b, target);
    if (!heights.some((h) => Math.abs(h - z) < 0.01)) heights.push(z);
  }
  return heights;
}

/** Contiguous portions of a profile at or above the cloud-evidence threshold. */
export function moistLayers(nodes: readonly FieldNode[]) {
  const threshold = CLOUD_RH_THRESHOLD_PERCENT;
  const layers: { baseM: number; topM: number }[] = [];
  for (let i = 1; i < nodes.length; i++) {
    const a = nodes[i - 1], b = nodes[i];
    if (!Number.isFinite(a.value) || !Number.isFinite(b.value) || Math.max(a.value, b.value) < threshold) continue;
    let baseM = a.altitudeM, topM = b.altitudeM;
    if (a.value < threshold) baseM = crossingHeight(a, b, threshold);
    if (b.value < threshold) topM = crossingHeight(a, b, threshold);
    if (topM - baseM < 1) continue;
    const last = layers[layers.length - 1];
    if (last && Math.abs(last.topM - baseM) < 1) last.topM = topM;
    else layers.push({ baseM, topM });
  }
  return layers;
}

export function linearPath(points: readonly (Point | null)[]): string {
  let open = false;
  return points
    .map((p) => {
      if (!p) {
        open = false;
        return '';
      }
      const cmd = open ? 'L' : 'M';
      open = true;
      return `${cmd}${round(p.x)},${round(p.y)}`;
    })
    .join('');
}
