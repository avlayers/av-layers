/** Switches for the style of the wind and for values on the map. */
import { Toggle } from '@av/ui';
import { format } from '../core/format.ts';
import { isIn3d, S, shownLayer } from '../core/state.ts';

interface OptionProps {
  readonly id: string;
  readonly isOn: boolean;
  readonly label: string;
  readonly text: string;
  /** There is something on the map that it draws. */
  readonly has: boolean;
}
/** The 3D view has none of them. */
const Option = ({ id, isOn, label, text, has }: OptionProps) => (
  <Toggle act={`drawn:${id}`} label={label} on={isOn && has} disabled={!has || isIn3d()}>
    {text}
  </Toggle>
);
/** All four are always there, so no row of the picker moves when the wind or the layer is switched. */
export function WindStyles() {
  const { wind, flow, marks, numbers, peaks } = S.map;
  const any = wind || shownLayer() !== null;
  const { wind: speed, units, halfFeather } = format();
  const [half, full] = [halfFeather, 2 * halfFeather].map(speed);
  return (
    <div class="layer-options">
      <Option id="flow" isOn={flow} has={wind} label="Trails: moving lines" text="Trails" />
      <Option
        id="marks"
        isOn={marks}
        has={wind}
        label={`Barbs: half ${half}, full ${full} ${units.wind}`}
        text="Barbs"
      />
      <span />
      <Option id="numbers" isOn={numbers} has={any} label="Values on the map" text="Values" />
      <Option id="peaks" isOn={peaks} has={any} label="Min/max in view" text="Min/max" />
    </div>
  );
}
