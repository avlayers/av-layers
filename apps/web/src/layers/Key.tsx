/** The key on the map: name, colours, numbers. Swipe it for the next layer, tap it for all of them. */
import { lackOf } from '@av/feed';
import { Icon } from '@av/ui';
import { act } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, shownLayer, type Colour } from '../map/layers.ts';

/** A finger that goes this far turns to the next layer, px. */
const SWIPE = 52;
let turned = 0;
slider('key', {
  start() {
    turned = 0;
  },
  move({ dx }) {
    const steps = Math.trunc(dx / SWIPE);
    if (steps === turned) return;
    act(`next-layer:${steps > turned ? -1 : 1}`);
    turned = steps;
  }
});
interface Cell {
  /** null: no colour, values around zero. */
  readonly color: string | null;
  readonly words: string;
}
/** The steps of a layer from the least to the most; sinking air before rising air. */
function cellsOf(id: Colour): readonly Cell[] {
  const { scale, below, step } = LAYERS[id];
  const { steps, colors } = scale();
  const up = steps.map((value, i) => ({ color: colors[i]!, words: step(value).replace(',', '') }));
  if (!below) return up;
  const down = below.steps.map((value, i) => ({ color: below.colors[i]!, words: `−${step(value)}` }));
  return [...down.reverse(), { color: null, words: '0' }, ...up];
}
export function Key() {
  const id = shownLayer();
  if (!id) return null;
  const { name, short, unit } = LAYERS[id];
  const cells = cellsOf(id);
  const lack = lackOf(layerReading(id));
  const isBlank = lack?.state === 'blank';
  return (
    <button
      class="key"
      data-wait={lack?.state === 'loading' ? '' : undefined}
      data-slide="key"
      data-act="layers"
      aria-label={`${name}, ${unit()}${isBlank ? ', no data' : ''}. Tap for all layers, swipe for the next`}
    >
      <b>
        {short}
        {isBlank ? <Icon id="off" size={18} weight={2.2} /> : <small>{unit()}</small>}
      </b>
      <span class="key-colours" style={{ '--fade': String(S.map.fade) }}>
        {cells.map(({ color }, i) => (
          <i key={i} data-clear={color ? undefined : ''} style={{ '--c': color ?? 'transparent' }} />
        ))}
      </span>
      <span class="key-steps">
        {cells.map(({ words }, i) => (
          <u key={i}>{words}</u>
        ))}
      </span>
    </button>
  );
}
