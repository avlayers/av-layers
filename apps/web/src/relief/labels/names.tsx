/** Names of visible summits and, in the view from outside, of towns. */
import { distance, type Pos } from '@av/pilot';
import { by } from '@av/sky/math';
import { format } from '../../core/format.ts';
import { mapStage } from '../../map/MapView.tsx';
import type { LabelSheet } from './sheet.tsx';

/** Names of the map have ranks: from this one on they are summits, below it towns with the largest first. */
const SUMMIT = 4;
/** Range of the distance of a summit, m, and number of names, in the view from launch and from outside. */
const FROM_LAUNCH = { near: 900, far: 60_000, max: 11 };
const FROM_OUTSIDE = { near: -1, far: 13_500, max: 9 };
/** Number of summits that are checked. */
const TRIED = 60;
/** Half the width of a letter, px. */
const LETTER = { peak: 3.6, town: 3.9 };

interface Summit {
  readonly text: string;
  readonly at: Pos;
  readonly z: number;
  readonly metres: number;
}
/** High and near summits first; from launch those that stand out. `eyeZ` is the height of the camera, m. */
function weightFrom(eyeZ: number | null): (summit: Summit) => number {
  if (eyeZ === null) return ({ z, metres }) => (z - 1200) / (metres + 6000);
  return ({ z, metres }) => (z - eyeZ + 600) / (metres + 1500) + (z - 1800) / 9000;
}
function summits({ context: { world, isFromLaunch, eye } }: LabelSheet): readonly Summit[] {
  const here = isFromLaunch ? world.fromPoint(eye) : null;
  const from: Pos = here ? [here[0], here[1]] : world.middle;
  const { near, far } = isFromLaunch ? FROM_LAUNCH : FROM_OUTSIDE;
  const weight = weightFrom(here && here[2]);
  return (mapStage()?.land?.names() ?? [])
    .filter(({ rank }) => rank >= SUMMIT)
    .map(({ text, at, height }): Summit => {
      const z = Math.max(height ?? 0, world.land(...at));
      return { text, at, z, metres: distance(at, from) };
    })
    .filter(({ metres }) => metres > near && metres < far)
    .sort(by(summit => -weight(summit)))
    .slice(0, TRIED);
}
function peaks(sheet: LabelSheet): void {
  const { context, room } = sheet;
  const { max } = context.isFromLaunch ? FROM_LAUNCH : FROM_OUTSIDE;
  let count = 0;
  for (const { text, at, z } of summits(sheet)) {
    if (count === max) return;
    const point = sheet.at(at, z + 20);
    if (!point) continue;
    const [x, y] = point;
    const half = text.length * LETTER.peak + 4;
    const isIn = y >= 22 && y <= context.h - 40;
    if (
      !isIn ||
      !room.free([x - half, y - 26, x + half, y - 6]) ||
      context.isHidden(context.world.toPoint(...at, z + 20))
    )
      continue;
    room.take([x - half, y - 26, x + half, y - 4]);
    const content = (
      <>
        {text}
        {context.isFromLaunch && <small>{format().height(z)}</small>}
      </>
    );
    sheet.label(`peak${text}${at[0]}`, [x, y - 25], 'peak', content, { isMiddle: true });
    count++;
  }
}
/** Closer than this smaller towns have names too, km. */
const CLOSE = 14;
function towns(sheet: LabelSheet): void {
  const { context, room } = sheet;
  const { world, zoom } = context;
  const smallest = zoom < CLOSE ? 1 : 0;
  for (const { text, at, rank } of mapStage()?.land?.names() ?? []) {
    if (rank > smallest || !world.inside(...at)) continue;
    const z = world.land(...at) + 30;
    const point = sheet.at(at, z);
    if (!point || context.isHidden(world.toPoint(...at, z))) continue;
    const [x, y] = point;
    const half = text.length * LETTER.town + 4;
    if (room.claim([x - half, y - 9, x + half, y + 9]))
      sheet.label(`town${text}`, [x, y - 9], 'town', text, { isMiddle: true });
  }
}
export function names(sheet: LabelSheet): void {
  peaks(sheet);
  if (!sheet.context.isFromLaunch) towns(sheet);
}
