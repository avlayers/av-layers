/** Under the picture of a route: its speed and what can be done with the line, or with the turnpoint that is picked. */
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { S } from '../core/state.ts';
import { U } from '../core/world.ts';

interface ToolProps {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  /** There is nothing for it to do. */
  readonly idle?: boolean;
}
const Tool = ({ act, icon, label, idle }: ToolProps) => (
  <button data-act={act} aria-label={label} disabled={idle}>
    <Icon id={icon} size={21} weight={2.2} />
  </button>
);
function SpeedButton() {
  const { speed, overGround } = S.route;
  const words = U().wind(speed);
  const label = overGround
    ? `Average over the ground, ${words}. Tap to count the wind`
    : `Average in still air, ${words}, wind counted. Tap for speed over the ground`;
  return (
    <button class="speed" data-act="route-ground" aria-label={label}>
      {words}
      <Icon id={overGround ? 'route' : 'gust'} size={17} weight={2.4} />
    </button>
  );
}
export function Tools() {
  if (S.route.selected !== null)
    return (
      <div class="route-tools">
        <Tool act="route-glide" icon="slope" label="Glide from here" />
        <Tool act="route-here" icon="lift" label="Forecast here" />
        <Tool act="route-drop" icon="trash" label="Remove this turnpoint" />
        <Tool act="route-pick:" icon="check" label="Done" />
      </div>
    );
  return (
    <div class="route-tools">
      <Tool act="route-speed:-1" icon="minus" label="Slower" />
      <SpeedButton />
      <Tool act="route-speed:1" icon="plus" label="Faster" />
      <Tool act="route-undo" icon="undo" label="Undo" idle={!S.route.past.length} />
      <Tool act="route-loop" icon="loop" label="Close the loop" idle={S.route.points.length < 3} />
      <Tool act="route-turn" icon="swap" label="Fly it the other way" />
      <Tool act="route-clear" icon="trash" label="Clear the route" />
    </div>
  );
}
