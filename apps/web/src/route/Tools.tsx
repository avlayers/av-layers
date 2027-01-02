/** Tools for the route, or for the selected place on it. */
import type { Flight } from '@av/pilot';
import { format, isIn3d, isWide, S, type Command } from '@av/state/view';
import type { IconRef } from '@av/tokens/icons';
import { Icon, spoken, Word } from '@av/ui';
import { useBeat } from '../parts/hooks.ts';
import { hasSelection } from './selection.ts';
import { routeSpeedNow, selectedTools } from './flight.ts';
import { paneIcons } from '@av/tokens/pane-icons';

interface ToolProps {
  readonly act: Command;
  readonly icon: IconRef;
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
function SpeedButton() {
  const { speed, overGround } = routeSpeedNow();
  const { wind, units } = format();
  const [now, other] = overGround ? ['wind included', 'in still air'] : ['plus forecast wind', 'over ground'];
  const label = `${wind(speed)} ${units.wind} average speed, ${now}. Tap: ${other}`;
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
interface PlaceProps {
  readonly canGlide: boolean;
  readonly canForecast: boolean;
  readonly canDelete: boolean;
  readonly canUndo: boolean;
}
export const PlaceTools = ({ canGlide, canForecast, canDelete, canUndo }: PlaceProps) => (
  <div class="route-tools">
    <Tool act="route-glide" icon="slope" label="Glide from here" word="Glide" disabled={!canGlide} />
    <Tool act="route-here" icon="lift" label="Forecast here" word="Forecast" disabled={!canForecast} />
    {canDelete && <Tool act="route-drop" icon="trash" label="Delete turnpoint" word="Delete" />}
    {canUndo && <Tool act="route-undo" icon="undo" label="Undo" />}
    <Tool act="route-pick:" icon={paneIcons.check} label="Done" />
  </div>
);
export function Tools({ flown }: { readonly flown: Flight | null }) {
  useBeat();
  if (isIn3d() && !isWide()) return null;
  if (hasSelection()) {
    if (isIn3d() && S.play) return null;
    const { forecast, glide } = selectedTools(flown);
    return (
      <PlaceTools
        canForecast={!!forecast}
        canGlide={!!glide}
        canDelete={S.route.selected !== null}
        canUndo={S.route.along !== null && S.route.history.length > 0}
      />
    );
  }
  return (
    <div class="route-tools">
      <Tool act="route-speed:-1" icon={paneIcons.minus} label="Slower" />
      <SpeedButton />
      <Tool act="route-speed:1" icon="plus" label="Faster" />
      <Tool act="route-undo" icon="undo" label="Undo" disabled={!S.route.history.length} />
      <Tool act="route-loop" icon="loop" label="Return to start" word="Return" disabled={S.route.points.length < 3} />
      <Tool act="route-turn" icon={paneIcons.swap} label="Reverse" />
      <Tool act="route-clear" icon="trash" label="Clear" />
    </div>
  );
}
