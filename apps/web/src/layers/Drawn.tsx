/** How the wind is drawn, and numbers on the map. */
import { Svg } from '@av/ui';
import { S } from '../core/state.ts';
import { shownLayer } from '../map/layers.ts';

/** Signs that only make sense here. */
const SIGNS = {
  flow: '<path d="M2 8q5.500 -4 11 0t11 0M2 16q5.500 4 11 0t11 0" stroke-width="2.200"/>',
  barb: '<path d="M5 20L18 5l5.500 3M15.400 8l5 2.700M12.800 11l2.600 1.400" stroke-width="2.100"/><circle cx="5" cy="20" r="1.600" fill="currentColor"/>',
  arrow: '<path d="M4 19L20 6M11.500 5.500L20.500 5.500l-1 9" stroke-width="2.300"/>',
  peaks: '<path d="M8 4l5 7.500H3z" fill="currentColor"/><path d="M17 21l-5-7.500h10z"/>'
} as const;
interface OptionProps {
  readonly id: string;
  readonly isOn: boolean;
  readonly say: string;
  readonly sign?: keyof typeof SIGNS;
  readonly words?: string;
}
const Option = ({ id, isOn, say, sign, words }: OptionProps) => (
  <button role="switch" aria-checked={isOn} aria-label={say} data-act={`drawn:${id}`}>
    {sign && (
      <Svg
        of={`<svg width="22" height="22" viewBox="0 0 26 24" fill="none" stroke="currentColor" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${SIGNS[sign]}</svg>`}
      />
    )}
    {words}
  </button>
);
function WindOptions() {
  const { flow, marks, mark } = S.map;
  const say = 'Wind barbs: a half feather is 5 knots, a full one 10';
  return (
    <>
      <Option id="flow" isOn={flow} say="Flowing lines" sign="flow" words="Flow" />
      <Option id="barb" isOn={marks && mark === 'barb'} say={say} sign="barb" words="Barbs" />
      <Option id="arrow" isOn={marks && mark === 'arrow'} say="Arrows" sign="arrow" />
    </>
  );
}
export function Drawn() {
  const { wind, numbers, peaks } = S.map;
  if (!wind && !shownLayer()) return null;
  return (
    <div class="drawn">
      {wind && <WindOptions />}
      <span />
      <Option id="numbers" isOn={numbers} say="Numbers on the map" words="123" />
      <Option id="peaks" isOn={peaks} say="Highest and lowest in view" sign="peaks" />
    </div>
  );
}
