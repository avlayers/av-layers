/** What is that mountain? The high and the near ones, if you can see them; towns only from outside. */
import { distance, type Pos } from '@av/pilot';
import { by } from '@av/sky/math';
import { U } from '../../core/world.ts';
import { mapStage } from '../../map/MapView.tsx';
import type { Sheet } from './sheet.tsx';

/** Names of the map from this rank on are summits, below it towns, the greatest first. */
const SUMMIT = 4;
/** How far away a summit may be, m, and how many get a name, from the launch and from outside. */
const FROM_LAUNCH = { near: 900, far: 60_000, most: 11 };
const FROM_OUTSIDE = { near: -1, far: 13_500, most: 9 };
/** Only so many are tried. */
const TRIED = 60;
/** Half a letter, px. */
const LETTER = { peak: 3.6, town: 3.9 };

interface Summit {
  readonly text: string;
  readonly at: Pos;
  readonly z: number;
  readonly metres: number;
}
/** The best known first: high ones that are near. Seen from launch, those that stand up in front of you. */
function weightFrom(eyeZ: number | null): (summit: Summit) => number {
  if (eyeZ === null) return ({ z, metres }) => (z - 1200) / (metres + 6000);
  return ({ z, metres }) => (z - eyeZ + 600) / (metres + 1500) + (z - 1800) / 9000;
}
function summits({ kit: { world, standing, eye } }: Sheet): readonly Summit[] {
  const here = standing ? world.back(eye) : null;
  const from: Pos = here ? [here[0], here[1]] : world.middle;
  const { near, far } = standing ? FROM_LAUNCH : FROM_OUTSIDE;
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
function peaks(sheet: Sheet): void {
  const { kit, room } = sheet;
  const { most } = kit.standing ? FROM_LAUNCH : FROM_OUTSIDE;
  let count = 0;
  for (const { text, at, z } of summits(sheet)) {
    if (count === most) return;
    const point = sheet.at(at, z + 20);
    if (!point) continue;
    const [x, y] = point;
    const half = text.length * LETTER.peak + 4;
    const isIn = y >= 22 && y <= kit.h - 40;
    if (!isIn || !room.free([x - half, y - 26, x + half, y - 6]) || kit.hidden(kit.world.at(...at, z + 20))) continue;
    room.take([x - half, y - 26, x + half, y - 4]);
    const words = (
      <>
        {text}
        {kit.standing && <small>{U().height(z)}</small>}
      </>
    );
    sheet.word(`peak${text}${at[0]}`, [x, y - 25], 'peak', words, { isMiddle: true });
    count++;
  }
}
/** Closer than this towns of the second size have names too, km. */
const CLOSE = 14;
function towns(sheet: Sheet): void {
  const { kit, room } = sheet;
  const { world, zoom } = kit;
  const smallest = zoom < CLOSE ? 1 : 0;
  for (const { text, at, rank } of mapStage()?.land?.names() ?? []) {
    if (rank > smallest || !world.inside(...at)) continue;
    const z = world.land(...at) + 30;
    const point = sheet.at(at, z);
    if (!point || kit.hidden(world.at(...at, z))) continue;
    const [x, y] = point;
    const half = text.length * LETTER.town + 4;
    if (room.claim([x - half, y - 9, x + half, y + 9]))
      sheet.word(`town${text}`, [x, y - 9], 'town', text, { isMiddle: true });
  }
}
export function names(sheet: Sheet): void {
  peaks(sheet);
  if (!sheet.kit.standing) towns(sheet);
}
