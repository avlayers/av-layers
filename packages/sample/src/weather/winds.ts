/** The wind high above the ground through the week, by hour and height, km/h as [east, south]. */
import { clamp, mix } from '@av/sky/math';

export type Wind = readonly [east: number, south: number];
type Pair = readonly [from: number, speed: number];
const RAD = Math.PI / 180;

const HEIGHTS = [1000, 2000, 3000, 4500] as const;
/** Below the first and above the last height the change goes on this far, as a share of a step. */
const BELOW = -0.35;
const ABOVE = 1.2;
const WEEK: readonly (readonly [hour: number, ...Pair[]])[] = [
  [-24, [250, 10], [262, 18], [270, 28], [275, 42]],
  [-12, [245, 12], [260, 20], [268, 30], [272, 44]],
  [-2, [240, 6], [258, 12], [268, 20], [278, 32]],
  [0, [235, 4], [258, 8], [268, 15], [280, 28]],
  [12, [230, 3], [250, 6], [262, 12], [275, 25]],
  [18, [220, 3], [240, 7], [258, 13], [270, 24]],
  [24, [190, 5], [195, 20], [195, 34], [205, 48]],
  [33, [175, 12], [185, 38], [190, 56], [205, 76]],
  [39, [172, 14], [185, 42], [190, 60], [206, 82]],
  [45, [190, 8], [200, 26], [205, 42], [215, 60]],
  [51, [300, 4], [300, 9], [295, 15], [290, 28]],
  [60, [330, 3], [322, 5], [312, 9], [300, 20]],
  [66, [320, 3], [312, 5], [300, 10], [290, 20]],
  [72, [240, 4], [240, 8], [240, 14], [245, 28]],
  [84, [215, 5], [228, 10], [235, 17], [240, 34]],
  [90, [250, 10], [250, 20], [250, 32], [250, 48]],
  [96, [290, 14], [300, 26], [305, 40], [310, 60]],
  [108, [295, 16], [305, 30], [308, 44], [312, 64]],
  [114, [300, 13], [308, 26], [312, 38], [318, 54]],
  [120, [340, 5], [350, 9], [350, 15], [340, 24]],
  [132, [40, 3], [30, 5], [10, 8], [350, 16]],
  [144, [30, 4], [20, 9], [15, 14], [10, 26]],
  [156, [25, 5], [18, 9], [12, 14], [10, 28]],
  [168, [20, 4], [20, 10], [15, 16], [10, 28]]
];
const STEPS = WEEK.map(([hour, ...levels]) => ({
  hour,
  levels: levels.map(([from, speed]): Wind => [-Math.sin(from * RAD) * speed, Math.cos(from * RAD) * speed])
}));
/** The step of a sorted list that holds a value; the first and the last reach outwards. */
const stepAt = (starts: readonly number[], value: number): number => {
  const next = starts.findIndex(start => start > value);
  return clamp((next < 0 ? starts.length : next) - 1, 0, starts.length - 2);
};
const HOURS = STEPS.map(({ hour }) => hour);

export function windAloft(z: number, t: number): Wind {
  const i = stepAt(HOURS, t);
  const j = stepAt(HEIGHTS, z);
  const [before, after] = [STEPS[i]!, STEPS[i + 1]!];
  const time = clamp((t - before.hour) / (after.hour - before.hour));
  const up = clamp((z - HEIGHTS[j]!) / (HEIGHTS[j + 1]! - HEIGHTS[j]!), BELOW, ABOVE);
  const part = (axis: 0 | 1) =>
    mix(
      mix(before.levels[j]![axis], before.levels[j + 1]![axis], up),
      mix(after.levels[j]![axis], after.levels[j + 1]![axis], up),
      time
    );
  return [part(0), part(1)];
}
export const times = ([east, south]: Wind, factor: number): Wind => [east * factor, south * factor];
/** Turned to the right, radians. */
export const turned = ([east, south]: Wind, by: number): Wind => [
  east * Math.cos(by) - south * Math.sin(by),
  east * Math.sin(by) + south * Math.cos(by)
];
/** Air that moves along a compass direction. */
export const along = (degrees: number, speed: number): Wind => [
  Math.sin(degrees * RAD) * speed,
  -Math.cos(degrees * RAD) * speed
];
export const sum = (...winds: readonly Wind[]): Wind => [
  winds.reduce((all, [east]) => all + east, 0),
  winds.reduce((all, [, south]) => all + south, 0)
];
