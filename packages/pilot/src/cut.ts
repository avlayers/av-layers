/** The terrain profile through a launch: from the landing up to the launch, and on to the ridge behind it. */
import type { Spot } from './facts.ts';
import { bearing, distance, type Pos } from './geo.ts';
import { along, footOf, type Relief } from './relief.ts';

type Profile = readonly (readonly [metres: number, height: number])[];
interface Cut {
  /** Metres in front of the launch (negative) and the height there, launch last. */
  readonly front: Profile;
  /** Metres behind the launch and the height there, launch first. */
  readonly back: Profile;
  /** Metres from the launch to the foot of the slope. */
  readonly reach: number;
}

const FRONT = 62;
const BACK = 40;
/** Smooths the noise of the height grid. */
function smoothed(line: Profile): [number, number][] {
  return line.map(([metres], i) => {
    let weight = 0;
    let sum = 0;
    for (let k = -3; k <= 3; k++) {
      const near = line[i + k];
      if (near) {
        const w = 4 - Math.abs(k);
        weight += w;
        sum += near[1] * w;
      }
    }
    return [metres, sum / weight];
  });
}
/** Moves the end of a line to the height of the launch. The correction fades out over nine points. */
function alignEnd(line: [number, number][], end: number, height: number): Profile {
  const off = height - line[end]![1];
  return line.map(([metres, z], i) => [metres, z + off * Math.max(0, 1 - Math.abs(i - end) / 9)] as const);
}

/** The profile runs to `landing`, or down the slope to its foot. Null while the ground is not known. */
export function groundCut(relief: Relief, spot: Spot, landing: Pos | null): Cut | null {
  const faces = spot.faces ?? 180;
  const foot = landing ?? footOf(relief, spot.at, faces)?.at;
  if (!foot) return null;
  const reach = Math.max(500, distance(foot, spot.at));
  const out = along(relief, spot.at, bearing(spot.at, foot), 0, reach * 1.22, FRONT);
  const up = along(relief, spot.at, faces + 180, 0, 3200, 60);
  if (out.length < 8 || up.length < 8) return null;
  let crest = 0;
  up.forEach(([, z], i) => {
    if (z > up[crest]![1] + 6) crest = i;
  });
  const behind = along(relief, spot.at, faces + 180, 0, Math.max(900, Math.min(3000, up[crest]![0] + 650)), BACK);
  const front = smoothed(out.map(([metres, z]) => [-metres, z] as const).reverse());
  const back = smoothed(behind.length < 8 ? up : behind);
  return { front: alignEnd(front, front.length - 1, spot.alt), back: alignEnd(back, 0, spot.alt), reach };
}
