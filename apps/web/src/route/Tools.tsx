/** Tools for the route, or for the selected place on it. */
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { hourOf } from '../core/time.ts';
import { useBeat } from '../parts/hooks.ts';
import { hasSelection } from './commands.ts';
import { placeNow } from './flight.ts';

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
  const label = overGround ? `Mean ground speed ${value}. Tap: airspeed` : `Mean airspeed ${value}. Tap: ground speed`;
  return (
    <button class="speed" data-act="route-ground" aria-label={label}>
      {value}
      <Icon id={overGround ? 'route' : 'wind'} size="sm" />
    </button>
  );
}
/** The time and the height of the wing at the selected place. */
function Passing() {
  const place = placeNow();
  if (!place) return null;
  const { clock, altitude } = format();
  return (
    <output class="passing">
      <b>{clock(hourOf(place.t))}</b>
      {place.z !== null && <small>{altitude(place.z)}</small>}
    </output>
  );
}
const PlaceTools = () => (
  <div class="route-tools">
    <Passing />
    <Tool act="route-glide" icon="slope" label="Glide from here" />
    <Tool act="route-here" icon="lift" label="Forecast here" />
    {S.route.selected !== null && <Tool act="route-drop" icon="trash" label="Delete turnpoint" />}
    <Tool act="route-pick:" icon="check" label="Done" />
  </div>
);
export function Tools() {
  useBeat();
  if (hasSelection()) return <PlaceTools />;
  return (
    <div class="route-tools">
      <Tool act="route-speed:-1" icon="minus" label="Slower" />
      <SpeedButton />
      <Tool act="route-speed:1" icon="plus" label="Faster" />
      <Tool act="route-undo" icon="undo" label="Undo" disabled={!S.route.history.length} />
      <Tool act="route-loop" icon="loop" label="Return to start" disabled={S.route.points.length < 3} />
      <Tool act="route-turn" icon="swap" label="Reverse" />
      <Tool act="route-clear" icon="trash" label="Clear" />
    </div>
  );
}
