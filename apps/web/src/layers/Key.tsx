/** The legend of the layer on the map, with the run that it is from. A tap opens the layer picker, an arrow or a swipe the next layer. */
import { useRef } from 'preact/hooks';
import { lackOf, valueOf } from '@av/feed';
import { emsOf } from '@av/sky/svg';
import { colorAt, drawn, type Scale } from '@av/tokens';
import { Icon } from '@av/ui';
import { runText } from '../core/forecast.ts';
import { whyMissing } from '../core/lack.ts';
import { act } from '../core/run.ts';
import { S, shownLayer } from '../core/state.ts';
import { inSteps, slider } from '../core/touch.ts';
import { layerReading, scalesOf } from '../map/fields.ts';
import { LAYERS, type Colour } from '../map/layers.ts';

/** Length of a swipe to the next layer, px. */
const SWIPE = 52;
slider(
  'key',
  inSteps(SWIPE, steps => act(`next-layer:${-Math.sign(steps)}`))
);
interface Cell {
  /** Null for values around zero, which have no colour. */
  readonly color: string | null;
  readonly text: string;
}
/** Of more steps than this every second one has a number, unless the scale names them. */
const MANY = 6;
/** Eight steps have no room for the zero of `0.3`. */
const bare = (text: string): string => text.replace(/^0(?=\.)/, '');
/** Width of the colours on the narrowest phone, in em of the numbers. */
const EMS = 12;
/** Every second number, down from the last one, if two of them would touch. */
function withRoom(cells: readonly Cell[]): readonly Cell[] {
  const { length } = cells;
  const isTight = cells.some(({ text }) => emsOf(text) > EMS / length);
  return isTight ? cells.map((cell, i) => ((length - i) % 2 ? cell : { ...cell, text: '' })) : cells;
}
/** The steps of a scale in ascending order, with sinking air before rising air. */
function cellsOf(id: Colour): readonly Cell[] {
  const { up, down } = scalesOf(id);
  const { step, tick = step } = LAYERS[id];
  const cells = (scale: Scale, text: (value: number) => string): Cell[] =>
    scale.steps.map((value, i, { length }) => {
      const isNumbered = scale.numbered?.includes(value) ?? (length <= MANY || i % 2 === 1);
      return { color: colorAt(scale, i), text: isNumbered ? text(value) : '' };
    });
  if (!down) return cells(up, tick);
  const below = cells(down, value => `−${bare(step(value))}`).reverse();
  return withRoom([...below, { color: null, text: '' }, ...cells(up, value => bare(step(value)))]);
}
export function Key() {
  /** The run of the values. It stays while another hour loads. */
  const source = useRef<string | null>(null);
  const id = shownLayer();
  if (!id) return null;
  const { name, short = name, unit, isBeta } = LAYERS[id];
  const cells = cellsOf(id);
  const reading = layerReading(id);
  const lack = lackOf(reading);
  const missing = whyMissing(lack);
  const from = valueOf(reading)?.from;
  if (from) source.current = runText(from);
  if (missing) source.current = null;
  const note = isBeta ? 'Beta' : null;
  const about = [name, note?.toLowerCase(), missing?.name.toLowerCase() ?? unit(), source.current]
    .filter(Boolean)
    .join(', ');
  return (
    <div class="key" data-slide="key" data-wait={lack?.state === 'loading' ? '' : undefined}>
      <button data-act="next-layer:-1" aria-label="Previous layer">
        <Icon id="back" size="sm" />
      </button>
      <button data-act="layers" aria-label={`${about}. Tap: all layers`}>
        <b>
          {short}
          {note && <small>{note}</small>}
          <small>{missing ? <Icon id={missing.icon} size="xs" /> : unit()}</small>
        </b>
        <span class="key-colours" style={{ '--fade': String(S.map.opacity * drawn.layer.opacity) }}>
          {cells.map(({ color }, i) => (
            <i key={i} data-clear={color ? undefined : ''} style={{ '--c': color ?? 'transparent' }} />
          ))}
        </span>
        <span class="key-steps">
          {cells.map(({ text }, i) => (
            <u key={i}>{text}</u>
          ))}
        </span>
        {source.current && (
          <small class="key-source" data-chosen={from && from.model === S.model ? '' : undefined}>
            {source.current}
          </small>
        )}
      </button>
      <button data-act="next-layer:1" aria-label="Next layer">
        <Icon id="next" size="sm" />
      </button>
    </div>
  );
}
