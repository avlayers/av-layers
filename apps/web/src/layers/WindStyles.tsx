/** Switches for the style of the wind and for values on the map. */
import { Toggle } from '@av/ui';
import { isIn3d, S, shownLayer } from '../core/state.ts';

interface OptionProps {
  readonly id: string;
  readonly isOn: boolean;
  readonly label: string;
  readonly text: string;
}
/** The 3D view has none of them. */
const Option = ({ id, isOn, label, text }: OptionProps) => (
  <Toggle act={`drawn:${id}`} label={label} on={isOn} disabled={isIn3d()}>
    {text}
  </Toggle>
);
export function WindStyles() {
  const { wind, flow, marks, numbers, peaks } = S.map;
  if (!wind && !shownLayer()) return null;
  return (
    <div class="layer-options">
      {wind && (
        <>
          <Option id="flow" isOn={flow} label="Trails: moving lines" text="Trails" />
          <Option id="marks" isOn={marks} label="Barbs: half 5 kt, full 10 kt" text="Barbs" />
        </>
      )}
      <span />
      <Option id="numbers" isOn={numbers} label="Values on the map" text="Values" />
      <Option id="peaks" isOn={peaks} label="Min/max in view" text="Min/max" />
    </div>
  );
}
