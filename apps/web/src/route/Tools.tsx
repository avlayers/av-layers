/** Tools for the route, or for the selected turnpoint. */
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';

interface ToolProps {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  readonly disabled?: boolean;
}
const Tool = ({ act, icon, label, disabled }: ToolProps) => (
  <button data-act={act} aria-label={label} disabled={disabled}>
    <Icon id={icon} />
  </button>
);
function SpeedButton() {
  const { speed, overGround } = S.route;
  const value = format().wind(speed);
  const label = overGround
    ? `Mean ground speed ${value}. Tap for airspeed`
    : `Mean airspeed ${value}. Tap for ground speed`;
  return (
    <button class="speed" data-act="route-ground" aria-label={label}>
      {value}
      <Icon id={overGround ? 'route' : 'wind'} size="sm" />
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
      <Tool act="route-undo" icon="undo" label="Undo" disabled={!S.route.history.length} />
      <Tool act="route-loop" icon="loop" label="Return to the start" disabled={S.route.points.length < 3} />
      <Tool act="route-turn" icon="swap" label="Reverse the route" />
      <Tool act="route-clear" icon="trash" label="Clear the route" />
    </div>
  );
}
