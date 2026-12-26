/** All labels and marks over the 3D view. */
import type { Rect } from '@av/map';
import { nearestTower, type FrameContext, type Puff, type Vec3 } from '@av/map/relief';
import { REASONS } from '@av/pilot';
import { shapes } from '@av/sky';
import { by } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../objects/index.ts';
import type { OpenView } from '../open.ts';
import type { Weather } from '../weather/index.ts';
import { heights } from './heights.tsx';
import { names } from './names.tsx';
import { pins } from './pins.ts';
import { LabelSheet } from './sheet.tsx';

const signOf = (art: string) => <Svg of={drawing('', { width: 46, height: 38, view: [-23, -26, 46, 38] }, art)} />;
const BOLT = signOf(shapes.bolt(0, -10, 1.7));
const WING = signOf(wing(2));
/** Puts a sign above its place. The names of summits keep clear of it. */
function sign(sheet: LabelSheet, id: string, x: number, y: number, art: typeof WING): void {
  sheet.room.take([x - 23, y - 30, x + 23, y + 8]);
  sheet.label(id, [x - 23, y - 30], 'sign', art);
}
const MAX_BOLTS = 9;
/** Below the nearest thunderclouds in the picture. */
function bolts(sheet: LabelSheet, puffs: readonly Puff[]): void {
  const { toScreen, world } = sheet.context;
  const nearest = nearestTower(sheet.context);
  const seen = puffs.flatMap(({ kind, at, z }, i) => {
    const point = kind === 'tower' ? toScreen(world.toPoint(...at, z - 250)) : null;
    return point && point[2] > nearest ? [{ id: `bolt${i}`, x: point[0], y: point[1], far: point[2] }] : [];
  });
  for (const { id, x, y } of seen.sort(by(({ far }) => far)).slice(0, MAX_BOLTS)) sign(sheet, id, x, y, BOLT);
}
/** What the sky of the picture does not show. */
const LACKS = { forecast: REASONS.missing.name, cloud: REASONS['cloud-unchecked'].name } as const;
interface LabelsProps {
  readonly context: FrameContext;
  /** Areas under buttons. */
  readonly blocked: readonly Rect[];
  readonly marks: readonly HeightMark[];
  readonly weather: Weather;
  readonly open: OpenView;
  /** Position and height of the wing during a flight along the path. */
  readonly flight: Vec3 | null;
}
export function Labels({ context, blocked, marks, weather, open, flight }: LabelsProps) {
  const sheet = new LabelSheet(context, blocked);
  pins(sheet, open);
  heights(sheet, marks);
  bolts(sheet, weather.puffs);
  const at = flight ?? open.wing;
  const point = at && sheet.at([at[0], at[1]], at[2]);
  if (point) sign(sheet, 'wing', ...point, WING);
  if (!flight) names(sheet);
  return (
    <>
      {weather.lacks && <span class="relief-lack">{LACKS[weather.lacks]}</span>}
      {sheet.children}
    </>
  );
}
