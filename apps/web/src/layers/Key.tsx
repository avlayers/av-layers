/** The key on the map: name, colours, numbers. Swipe it for the next layer, tap it for all of them. */
import { Icon } from '@av/ui';
import { S } from '../core/state.ts';
import { act } from '../core/run.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, shownLayer } from '../map/layers.ts';
import { slider } from '../shell/sliders.ts';

const SWIPE = 52;
let turned = 0;
slider('key', {
  start() {
    turned = 0;
  },
  move({ dx }) {
    const far = Math.trunc(dx / SWIPE);
    if (far !== turned) {
      act(`next-layer:${far > turned ? -1 : 1}`);
      turned = far;
    }
  }
});
export function Key() {
  const id = shownLayer();
  if (!id) return null;
  const info = LAYERS[id];
  const { steps, colors } = info.scale();
  const { below } = info;
  const blank = layerReading(id).state === 'blank';
  const cells: readonly (readonly [string | null, string])[] = [
    ...(below
      ? [
          ...below.steps.map((step, i) => [below.colors[i]!, `−${info.step(step)}`] as const).reverse(),
          [null, '0'] as const
        ]
      : []),
    ...steps.map((step, i) => [colors[i]!, info.step(step).replace(',', '')] as const)
  ];
  return (
    <button
      class="key"
      data-slide="key"
      data-act="layers"
      aria-label={`${info.name}, ${info.unit()}${blank ? ', no data' : ''}. Tap for all layers, swipe for the next`}
    >
      <b>
        {info.short}
        {blank ? <Icon id="off" size={18} weight={2.2} /> : <small>{info.unit()}</small>}
      </b>
      <span class="key-colours" style={{ '--fade': String(S.map.fade) }}>
        {cells.map(([color], i) => (
          <i key={i} data-clear={color ? undefined : ''} style={{ '--c': color ?? 'transparent' }} />
        ))}
      </span>
      <span class="key-steps">
        {cells.map(([, words], i) => (
          <u key={i}>{words}</u>
        ))}
      </span>
    </button>
  );
}
