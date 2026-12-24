/** The colour of lift. It stands alone, so a sign that only needs this does not bring a painter along. */
import { clamp, mix } from './math.ts';

type Ramp = readonly (readonly [number, readonly [number, number, number]])[];
const along3 = (ramp: Ramp, v: number): string => {
  let i = 0;
  while (i < ramp.length - 2 && v > ramp[i + 1][0]) i++;
  const [a, p] = ramp[i],
    [b, q] = ramp[i + 1],
    k = clamp((v - a) / (b - a));
  return `rgb(${p.map((c, n) => Math.round(mix(c, q[n], k))).join(' ')})`;
};
/** Lift by strength, m/s: pale when weak, hot when strong. Gets darker all the way, so it also works without colour vision. */
const FILL: Ramp = [
  [0.3, [255, 240, 199]],
  [1, [255, 218, 128]],
  [2, [251, 174, 92]],
  [3, [240, 122, 86]],
  [4, [214, 70, 84]],
  [5.5, [156, 26, 70]],
  [7, [96, 10, 48]]
];
export const liftTone = (climb: number): string => along3(FILL, climb);
/** The same scale for signs and numbers: dark enough to read on a light ground, and the other way round. */
const TEXT: Ramp = [
    [0.3, [133, 94, 0]],
    [1, [158, 84, 0]],
    [2, [188, 66, 20]],
    [3, [196, 38, 58]],
    [4, [176, 22, 66]],
    [5.5, [138, 14, 62]],
    [7, [96, 10, 48]]
  ],
  LIGHT: Ramp = [
    [0.3, [255, 236, 178]],
    [1, [255, 212, 112]],
    [2, [255, 178, 116]],
    [3, [255, 150, 130]],
    [4, [255, 140, 152]],
    [5.5, [255, 150, 182]],
    [7, [255, 172, 206]]
  ];
export const liftInk = (climb: number, dark = false): string => along3(dark ? LIGHT : TEXT, climb);
