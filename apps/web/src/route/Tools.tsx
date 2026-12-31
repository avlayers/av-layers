/** Tools for the route, or for the selected place on it. */
import type { IconName } from '@av/tokens/icons';
import { Icon, spoken, Word } from '@av/ui';
import { format } from '../core/format.ts';
import { render } from '../core/frames.ts';
import { isWide } from '../core/size.ts';
import { isIn3d, S } from '../core/state.ts';
import { DIAL_PX, inSteps, slider } from '../core/touch.ts';
import { useBeat } from '../parts/hooks.ts';
import { changeSpeed, hasSelection } from './commands.ts';
import { routeSpeedNow } from './flight.ts';

interface ToolProps {
  readonly act: string;
  readonly icon: IconName;
  readonly label: string;
  /** Below the icon with labels on. The default is the label. */
  readonly word?: string;
  readonly disabled?: boolean;
}
const Tool = ({ act, icon, label, word = label, disabled }: ToolProps) => (
  <button data-act={act} aria-label={spoken(word, label)} disabled={disabled}>
    <Icon id={icon} />
    <Word is={word} />
  </button>
);
/** A tap changes the kind of the speed, a drag sideways the speed. */
slider('route-speed', {
  sideways: true,
  pullOnly: true,
  ...inSteps(DIAL_PX, steps => {
    changeSpeed(steps);
    render();
  })
});
function SpeedButton() {
  const { speed, overGround } = routeSpeedNow();
  const { wind, units } = format();
  const [now, other] = overGround ? ['wind included', 'in still air'] : ['plus forecast wind', 'over ground'];
  const label = `Average speed ${wind(speed)} ${units.wind}, ${now}. Tap: ${other}`;
  return (
    <button class="speed" data-act="route-ground" data-slide="route-speed" aria-label={label}>
      {wind(speed)}
      <span>
        <small>{units.wind}</small>
        <i data-off={overGround ? '' : undefined}>
          <Icon id="wind" size="xs" />
        </i>
      </span>
    </button>
  );
}
const PlaceTools = () => (
  <div class="route-tools">
    <Tool act="route-glide" icon="slope" label="Glide from here" word="Glide" />
    <Tool act="route-here" icon="lift" label="Forecast here" word="Forecast" />
    {S.route.selected !== null && <Tool act="route-drop" icon="trash" label="Delete turnpoint" word="Delete" />}
    {S.route.along !== null && S.route.history.length > 0 && <Tool act="route-undo" icon="undo" label="Undo" />}
    <Tool act="route-pick:" icon="check" label="Done" />
  </div>
);
export function Tools() {
  useBeat();
  if (isIn3d() && !isWide()) return null;
  if (hasSelection()) return isIn3d() && S.play ? null : <PlaceTools />;
  return (
    <div class="route-tools">
      <Tool act="route-speed:-1" icon="minus" label="Slower" />
      <SpeedButton />
      <Tool act="route-speed:1" icon="plus" label="Faster" />
      <Tool act="route-undo" icon="undo" label="Undo" disabled={!S.route.history.length} />
      <Tool act="route-loop" icon="loop" label="Return to start" word="Return" disabled={S.route.points.length < 3} />
      <Tool act="route-turn" icon="swap" label="Reverse" />
      <Tool act="route-clear" icon="trash" label="Clear" />
    </div>
  );
}
