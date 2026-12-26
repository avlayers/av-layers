/** All labels and marks over the 3D view. */
import type { Rect } from '@av/map';
import type { FrameContext, Puff } from '@av/map/relief';
import { REASONS } from '@av/pilot';
import { UNKNOWN, shapes } from '@av/sky';
import { by } from '@av/sky/math';
import { drawing } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { wing } from '../../paint/wing.ts';
import type { HeightMark } from '../objects/index.ts';
import type { OpenView } from '../open.ts';
import type { Weather } from '../weather/index.ts';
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
const MAX_BOLTS = 9;
/** Below the nearest thunderclouds in the picture. */
function bolts(sheet: LabelSheet, puffs: readonly Puff[]): void {
  const { toScreen, world, isFromLaunch, zoom } = sheet.context;
  const min = isFromLaunch ? MIN_DISTANCE.standing : zoom * MIN_DISTANCE.outside;
  const seen = puffs.flatMap(({ kind, at, z }, i) => {
    const point = kind === 'tower' ? toScreen(world.toPoint(...at, z - 250)) : null;
    return point && point[2] > min ? [{ id: `bolt${i}`, x: point[0], y: point[1], far: point[2] }] : [];
  });
  for (const { id, x, y } of seen.sort(by(({ far }) => far)).slice(0, MAX_BOLTS))
    sheet.label(id, [x - 23, y - 30], 'sign', BOLT);
}
/** What the sky of the picture does not show. */
const LACKS = {
  forecast: { icon: 'off', name: 'No forecast', sign: '' },
  cloud: { icon: REASONS['cloud-unchecked'].icon, name: REASONS['cloud-unchecked'].name, sign: UNKNOWN }
} as const;
const Lack = ({ of }: { readonly of: keyof typeof LACKS }) => {
  const { icon, name, sign } = LACKS[of];
  return (
    <span class="relief-lack" role="img" aria-label={name}>
      <Icon id={icon} size="sm" />
      {sign}
    </span>
  );
};
interface LabelsProps {
  readonly context: FrameContext;
  /** Areas under buttons. */
  readonly blocked: readonly Rect[];
  readonly marks: readonly HeightMark[];
  readonly weather: Weather;
  readonly open: OpenView;
  /** Position and height of the wing during a flight along the path. */
  readonly flight: readonly [x: number, y: number, z: number] | null;
}
export function Labels({ context, blocked, marks, weather, open, flight }: LabelsProps) {
  const sheet = new LabelSheet(context, blocked);
  pins(sheet, open);
  heights(sheet, marks);
  bolts(sheet, weather.puffs);
  if (flight) {
    const [x, y, z] = flight;
    const point = sheet.at([x, y], z);
    if (point) sheet.label('wing', [point[0] - 23, point[1] - 30], 'sign', WING);
  } else names(sheet);
  return (
    <>
      {weather.lacks && <Lack of={weather.lacks} />}
      {sheet.children}
    </>
  );
}
