/** All labels and marks over the 3D view. */
import type { Rect } from '@av/map';
import type { FrameContext, Puff } from '@av/map/relief';
import type { Pos } from '@av/pilot';
import { shapes } from '@av/sky';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../objects/index.ts';
import { heights } from './heights.tsx';
import { names } from './names.tsx';
import { pins } from './pins.ts';
import { LabelSheet } from './sheet.tsx';

/** A sign above its place. */
const signAbove = (art: string) => <Svg of={drawing('', { width: 46, height: 38, view: [-23, -26, 46, 38] }, art)} />;
const BOLT = signAbove(shapes.bolt(0, -10, 1.7));
const WING = signAbove(wing(2));
/** Closer clouds have no bolt: km in the view from launch, and shares of the distance to the subject. */
const MIN_DISTANCE = { standing: 3, outside: 1.12 };
function bolts(sheet: LabelSheet, towers: readonly Puff[]): void {
  const { toScreen, world, isFromLaunch, zoom } = sheet.context;
  const min = isFromLaunch ? MIN_DISTANCE.standing : zoom * MIN_DISTANCE.outside;
  towers.forEach(({ at, z }, i) => {
    const point = toScreen(world.toPoint(...at, z - 250));
    if (point && point[2] > min) sheet.label(`bolt${i}`, [point[0] - 23, point[1] - 30], 'sign', BOLT);
  });
}
interface LabelsProps {
  readonly context: FrameContext;
  /** Areas under buttons. */
  readonly blocked: readonly Rect[];
  readonly marks: readonly HeightMark[];
  readonly towers: readonly Puff[];
  readonly landing: Pos | null;
  /** Position and height of the wing during a flight along the path. */
  readonly flight: readonly [x: number, y: number, z: number] | null;
}
export function Labels({ context, blocked, marks, towers, landing, flight }: LabelsProps) {
  const sheet = new LabelSheet(context, blocked);
  pins(sheet, landing);
  heights(sheet, marks);
  bolts(sheet, towers);
  if (flight) {
    const [x, y, z] = flight;
    const point = sheet.at([x, y], z);
    if (point) sheet.label('wing', [point[0] - 23, point[1] - 30], 'sign', WING);
  } else names(sheet);
  return <>{sheet.children}</>;
}
