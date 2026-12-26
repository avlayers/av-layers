/** The legend of the layer on the map. A tap opens the layer picker, a swipe selects the next layer. */
import { lackOf, valueOf } from '@av/feed';
import { compact } from '@av/pilot';
import { NO_DATA } from '@av/sky';
import { colorAt, type Scale } from '@av/tokens';
import { act } from '../core/run.ts';
import { S } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { layerReading, scalesOf } from '../map/fields.ts';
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
/** Of more steps than this every second one has a number. */
const MANY = 6;
/** Eight steps have no room for the zero of `0.3`. */
const bare = (text: string): string => text.replace(/^0(?=\.)/, '');
/** The steps of a scale in ascending order, with sinking air before rising air. */
function cellsOf(id: Colour): readonly Cell[] {
  const { up, down } = scalesOf(id);
  const { step } = LAYERS[id];
  const cells = (scale: Scale, text: (value: number) => string): Cell[] =>
    scale.steps.map((value, i, { length }) => ({
      color: colorAt(scale, i),
      text: length > MANY && i % 2 === 0 ? '' : text(value)
    }));
  if (!down) return cells(up, value => compact(step(value)));
  const below = cells(down, value => `−${bare(step(value))}`).reverse();
  return [...below, { color: null, text: '' }, ...cells(up, value => bare(step(value)))];
}
/** Where the values are from, for the name of the button. */
function sourceText(isBlank: boolean, model: string | undefined): string {
  if (isBlank) return ', no data';
  return model ? `, from ${model}` : '';
}
export function Key() {
  const id = shownLayer();
  if (!id) return null;
  const { name, short = name, unit } = LAYERS[id];
  const cells = cellsOf(id);
  const reading = layerReading(id);
  const lack = lackOf(reading);
  const isBlank = lack?.state === 'blank';
  const model = valueOf(reading)?.model;
  return (
    <button
      class="key"
      data-wait={lack?.state === 'loading' ? '' : undefined}
      data-slide="key"
      data-act="layers"
      aria-label={`${name}, ${unit()}${sourceText(isBlank, model)}. Tap for all layers, swipe for the next`}
    >
      <b>
        {short}
        {model && <small>{model}</small>}
        <small>{isBlank ? NO_DATA : unit()}</small>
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
