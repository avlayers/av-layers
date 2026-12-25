/** The legend of the layer on the map. A tap opens the layer picker, a swipe selects the next layer. */
import { lackOf } from '@av/feed';
import { compact } from '@av/pilot';
import { Icon } from '@av/ui';
import { act } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, shownLayer, type Colour } from '../map/layers.ts';

/** Length of a swipe to the next layer, px. */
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
  /** Null for values around zero, which have no colour. */
  readonly color: string | null;
  readonly text: string;
}
/** The steps of a scale in ascending order, with sinking air before rising air. */
function cellsOf(id: Colour): readonly Cell[] {
  const { scale, below, step } = LAYERS[id];
  const { steps, colors } = scale();
  const up = steps.map((value, i) => ({ color: colors[i]!, text: compact(step(value)) }));
  if (!below) return up;
  const down = below.steps.map((value, i) => ({ color: below.colors[i]!, text: `−${step(value)}` }));
  return [...down.reverse(), { color: null, text: '0' }, ...up];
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
        {isBlank ? <Icon id="off" size="sm" /> : <small>{unit()}</small>}
      </b>
      <span class="key-colours" style={{ '--fade': String(S.map.opacity) }}>
        {cells.map(({ color }, i) => (
          <i key={i} data-clear={color ? undefined : ''} style={{ '--c': color ?? 'transparent' }} />
        ))}
      </span>
      <span class="key-steps">
        {cells.map(({ text }, i) => (
          <u key={i}>{text}</u>
        ))}
      </span>
    </button>
  );
}
