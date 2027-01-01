/** Switches for the style of the wind and for values on the map. */
import { format, isIn3d, S, shownLayer, type ArgumentOf } from '@av/state/view';
import { Toggle } from '@av/ui';

interface OptionProps {
  readonly id: ArgumentOf<'drawn'>;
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
/** Keep the rows in place when the wind or the layer is switched. */
export function WindStyles() {
  const { wind, flow, marks, speeds, numbers, peaks } = S.map;
  const any = wind || shownLayer() !== null;
  const { wind: speed, units, halfFeather } = format();
  const [half, full] = [halfFeather, 2 * halfFeather].map(speed);
  return (
    <div class="wind-options">
      <div class="layer-options">
        <Option id="flow" isOn={flow} has={wind} label="Trails: moving lines" text="Trails" />
        <Option
          id="marks"
          isOn={marks}
          has={wind}
          label={`Barbs: half ${half}, full ${full} ${units.wind}`}
          text="Barbs"
        />
        <Option
          id="speeds"
          isOn={speeds}
          has={wind && marks}
          label={`Speeds on wind barbs, ${units.wind}`}
          text="Speeds"
        />
      </div>
      <div class="layer-options">
        <Option id="numbers" isOn={numbers} has={any} label="Values on the map" text="Values" />
        <Option id="peaks" isOn={peaks} has={any} label="Min/max in view" text="Min/max" />
      </div>
    </div>
  );
}
