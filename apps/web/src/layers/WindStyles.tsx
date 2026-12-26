/** Switches for the style of the wind and for values on the map. */
import { isIn3d, S } from '../core/state.ts';
import { shownLayer } from '../map/layers.ts';

interface OptionProps {
  readonly id: string;
  readonly isOn: boolean;
  readonly label: string;
  readonly text: string;
}
/** The 3D view has none of them. */
const Option = ({ id, isOn, label, text }: OptionProps) => (
  <button role="switch" aria-checked={isOn} disabled={isIn3d()} aria-label={label} data-act={`drawn:${id}`}>
    {text}
  </button>
);
function WindOptions() {
  const { flow, marks, mark } = S.map;
  return (
    <>
      <Option id="flow" isOn={flow} label="Trails: moving lines" text="Trails" />
      <Option id="barb" isOn={marks && mark === 'barb'} label="Barbs: half 5 kt, full 10 kt" text="Barbs" />
      <Option id="arrow" isOn={marks && mark === 'arrow'} label="Arrows" text="Arrows" />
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
      <Option id="numbers" isOn={numbers} label="Values on the map" text="Values" />
      <Option id="peaks" isOn={peaks} label="Min/max in view" text="Min/max" />
    </div>
  );
}
