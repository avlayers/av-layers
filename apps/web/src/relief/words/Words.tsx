/** All labels and marks over the 3D view. */
import type { Rect } from '@av/map';
import type { FrameContext, Puff } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../things/index.ts';
import { heights } from './heights.tsx';
import { names } from './names.tsx';
import { pins } from './pins.ts';
import { Sheet } from './sheet.tsx';

/** A sign above its place. */
const signAbove = (art: string) => <Svg of={drawing('', { width: 46, height: 38, view: [-23, -26, 46, 38] }, art)} />;
const BOLT = signAbove(shapes.bolt(0, -10, 1.7));
const WING = signAbove(wing(2));
/** Closer clouds have no bolt: km in the view from launch, and shares of the distance to the subject. */
const TOO_CLOSE = { standing: 3, outside: 1.12 };
function bolts(sheet: Sheet, towers: readonly Puff[]): void {
  const { toScreen, world, isFromLaunch, zoom } = sheet.kit;
  const min = isFromLaunch ? TOO_CLOSE.standing : zoom * TOO_CLOSE.outside;
  towers.forEach(({ at, z }, i) => {
    const point = toScreen(world.toPoint(...at, z - 250));
    if (point && point[2] > min) sheet.label(`bolt${i}`, [point[0] - 23, point[1] - 30], 'sign', BOLT);
  });
}
interface WordsProps {
  readonly kit: FrameContext;
  /** Areas under buttons. */
  readonly blocked: readonly Rect[];
  readonly marks: readonly HeightMark[];
  readonly towers: readonly Puff[];
  readonly landing: Pos | null;
  /** Position and height of the wing during a flight along the path. */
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
    if (point) sheet.label('rider', [point[0] - 23, point[1] - 30], 'sign', WING);
  } else names(sheet);
  return <>{sheet.children}</>;
}
