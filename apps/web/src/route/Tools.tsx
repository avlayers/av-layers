/** Tools for the route, or for the selected place on it. */
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { format } from '../core/format.ts';
import { S } from '../core/state.ts';
import { useBeat } from '../parts/hooks.ts';
import { hasSelection } from './commands.ts';

interface ToolProps {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  /** Beside the icon, if there is room. */
  readonly word?: string;
  readonly disabled?: boolean;
}
const Tool = ({ act, icon, label, word, disabled }: ToolProps) => (
  <button data-act={act} aria-label={label} disabled={disabled}>
    <Icon id={icon} />
    {word}
  </button>
);
function SpeedButton() {
  const { speed, overGround } = S.route;
  const { wind, units } = format();
  const value = wind(speed);
  const label = overGround ? `Mean ground speed ${value}. Tap: airspeed` : `Mean airspeed ${value}. Tap: ground speed`;
  return (
    <button class="speed" data-act="route-ground" aria-label={label}>
      {value}
      <span>
        <small>{units.wind}</small>
        <small>{overGround ? 'ground' : 'air'}</small>
      </span>
    </button>
  );
}
const PlaceTools = () => (
  <div class="route-tools">
    <Tool act="route-glide" icon="slope" label="Glide from here" word="Glide" />
    <Tool act="route-here" icon="lift" label="Forecast here" word="Forecast" />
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
