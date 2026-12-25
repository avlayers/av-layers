/** Words and signs over the picture. */
import type { Rect } from '@av/map';
import type { Kit, Puff } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { Svg } from '@av/ui';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../things/index.ts';
import { heights } from './heights.tsx';
import { names } from './names.tsx';
import { pins } from './pins.ts';
import { Sheet } from './sheet.tsx';

/** A sign that hangs over its place. */
const hanging = (art: string) => <Svg of={`<svg width="46" height="38" viewBox="-23 -26 46 38">${art}</svg>`} />;
const BOLT = hanging(shapes.bolt(0, -10, 1.7));
const RIDER = hanging(wing(2));
/** A tower closer than this stands in the face of the picture and gets no bolt: km from launch, and shares of the way to the subject. */
const TOO_CLOSE = { standing: 3, outside: 1.12 };
function bolts(sheet: Sheet, towers: readonly Puff[]): void {
  const { screen, world, standing, zoom } = sheet.kit;
  const least = standing ? TOO_CLOSE.standing : zoom * TOO_CLOSE.outside;
  towers.forEach(({ at, z }, i) => {
    const point = screen(world.at(...at, z - 250));
    if (point && point[2] > least) sheet.word(`bolt${i}`, [point[0] - 23, point[1] - 30], 'sign', BOLT);
  });
}
interface WordsProps {
  readonly kit: Kit;
  /** Places under buttons. */
  readonly blocked: readonly Rect[];
  readonly marks: readonly HeightMark[];
  readonly towers: readonly Puff[];
  readonly landing: Pos | null;
  /** Position and height of the wing that flies along a line. */
  readonly rider: readonly [x: number, y: number, z: number] | null;
}
export function Words({ kit, blocked, marks, towers, landing, rider }: WordsProps) {
  const sheet = new Sheet(kit, blocked);
  pins(sheet, landing);
  heights(sheet, marks);
  bolts(sheet, towers);
  if (rider) {
    const [x, y, z] = rider;
    const point = sheet.at([x, y], z);
    if (point) sheet.word('rider', [point[0] - 23, point[1] - 30], 'sign', RIDER);
  } else names(sheet);
  return <>{sheet.children}</>;
}
