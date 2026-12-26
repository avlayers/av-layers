/** Switches for the style of the wind and for values on the map. */
import type { IconName } from '@av/tokens/icons';
import { Icon } from '@av/ui';
import { isIn3d, S } from '../core/state.ts';
import { shownLayer } from '../map/layers.ts';

interface OptionProps {
  readonly id: string;
  readonly isOn: boolean;
  readonly label: string;
  readonly icon?: IconName;
  readonly text?: string;
}
/** The 3D view has none of them. */
const Option = ({ id, isOn, label, icon, text }: OptionProps) => (
  <button role="switch" aria-checked={isOn} disabled={isIn3d()} aria-label={label} data-act={`drawn:${id}`}>
    {icon && <Icon id={icon} />}
    {text}
  </button>
);
function WindOptions() {
  const { flow, marks, mark } = S.map;
  const barbs = 'Barbs: half feather 5 knots, full 10';
  return (
    <>
      <Option id="flow" isOn={flow} label="Flow: moving lines" icon="flow" text="Flow" />
      <Option id="barb" isOn={marks && mark === 'barb'} label={barbs} icon="barb" text="Barbs" />
      <Option id="arrow" isOn={marks && mark === 'arrow'} label="Arrows" icon="arrow" />
    </>
  );
}
export function WindStyles() {
  const { wind, numbers, peaks } = S.map;
  if (!wind && !shownLayer()) return null;
  return (
    <div class="wind-styles">
      {wind && <WindOptions />}
      <span />
      <Option id="numbers" isOn={numbers} label="Values on the map" text="123" />
      <Option id="peaks" isOn={peaks} label="Highest and lowest value in view" icon="peaks" />
    </div>
  );
}
