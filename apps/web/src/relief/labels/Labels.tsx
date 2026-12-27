/** All labels and marks over the 3D view. */
import type { Covers } from '@av/map';
import { nearestTower, type FrameContext, type Puff } from '@av/map/relief';
import { REASONS } from '@av/pilot';
import { shapes } from '@av/sky';
import { by } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { feed } from '../../core/feed.ts';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../objects/index.ts';
import { isInFlight, type OpenView } from '../open.ts';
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
function lackText(lacks: NonNullable<Weather['lacks']>): string {
  if (lacks === 'cloud') return REASONS['cloud-unchecked'].name;
  return REASONS[feed().online ? 'missing' : 'offline'].name;
}
interface LabelsProps {
  readonly context: FrameContext;
  /** Areas under buttons. */
  readonly covers: Covers;
  readonly marks: readonly HeightMark[];
  readonly weather: Weather;
  readonly open: OpenView;
}
export function Labels({ context, covers, marks, weather, open }: LabelsProps) {
  const sheet = new LabelSheet(context, covers);
  pins(sheet, open);
  heights(sheet, marks);
  bolts(sheet, weather.puffs);
  if (open.wing) {
    const [x, y, z] = open.wing.at;
    const point = sheet.at([x, y], z);
    if (point) sign(sheet, 'wing', ...point, WING);
  }
  if (!isInFlight(open)) names(sheet);
  return (
    <>
      {weather.lacks && <span class="relief-lack">{lackText(weather.lacks)}</span>}
      {sheet.children}
    </>
  );
}
