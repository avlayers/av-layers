/** The legend of the layer on the map. A tap opens the layer picker, a swipe the next layer. A model that the pilot has chosen is named. */
import { useRef } from 'preact/hooks';
import { lackOf, valueOf } from '@av/feed';
import { isDark } from '@av/pilot';
import { clamp } from '@av/air/math';
import { widthOf } from '@av/sky/svg';
import { colorAt, drawn, type Scale } from '@av/tokens';
import { Icon } from '@av/ui';
import { msOf } from '../core/clock.ts';
import { runText } from '../core/forecast.ts';
import { whyMissing } from '../core/lack.ts';
import { act } from '../core/run.ts';
import { frame } from '../core/size.ts';
import { middle, S, shownLayer, XC_WING_NAMES } from '../core/state.ts';
import { textScale } from '../dom/measure.ts';
import { inSteps, slider } from '../dom/touch.ts';
import { layerReading, scalesOf, xcHour } from '../map/fields.ts';
import { LAYERS, type Colour } from '../map/layers.ts';
import { isSurfaceDark } from '../paint/look.ts';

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
/** Labels begin at their colour, including on scales that only label every fourth or eighth step. */
function withRoom(cells: readonly Cell[], width: number): readonly Cell[] {
  let next = 0;
  return cells.map((cell, i) => {
    if (!cell.text) return cell;
    const x = (i * width) / cells.length;
    if (x < next) return { ...cell, text: '' };
    /* Leave room for equal-width digits even when the drawing font has a narrow 1. */
    next = x + widthOf(cell.text.replaceAll('1', '0'), 'xs') * textScale() + 2;
    return cell;
  });
}
/** The steps of a scale in ascending order, with sinking air before rising air. */
function cellsOf(id: Colour): readonly Cell[] {
  const { up, down } = scalesOf(id);
  const { step, tick = step } = LAYERS[id];
  const cells = (scale: Scale, text: (v: number) => string): Cell[] =>
    scale.steps.map((v, i, { length }) => ({
      color: colorAt(scale, i),
      text: (scale.numbered?.includes(v) ?? (length <= MANY || i % 2 === 1)) ? text(v) : ''
    }));
  if (!down) return cells(up, tick);
  return [
    ...cells(down, v => `−${bare(step(v))}`).reverse(),
    { color: null, text: '' },
    ...cells(up, v => bare(step(v)))
  ];
}
const WIN_TEXT = { day: 'Day', night: 'Night', hour: 'Hr' } as const;
const attr = (on: unknown) => (on ? '' : undefined);
function xcSummary(approx: boolean | undefined, fromName: string | undefined, ok: boolean) {
  const { polar, shape, window: win } = S.xc;
  const wing = XC_WING_NAMES[polar];
  const st = win === 'hour' && isDark(middle(), msOf(xcHour())) ? 'night' : win;
  return [
    [shape, st, wing, approx && 'coarse'].filter(Boolean).join(', '),
    ok &&
      `${approx ? '≈' : ''}${shape === 'triangle' ? 'Δ' : '→'} ${WIN_TEXT[st]} · ${wing}${S.model && fromName ? ` · ${fromName}` : ''}`
  ] as const;
}
function keyMeta(id: Colour, source: { current: string | null }) {
  const { name, short = name, unit, isBeta } = LAYERS[id];
  const reading = layerReading(id);
  const lack = lackOf(reading);
  const missing = whyMissing(reading);
  const field = valueOf(reading);
  const from = field?.from;
  if (from) source.current = runText(from);
  if (missing) source.current = null;
  const unitText = unit();
  const xc = id === 'xc' ? xcSummary(field?.approximate, from?.name, !missing) : null;
  const footer = (xc ? xc[1] : S.model && source.current) || null;
  const about = [
    name,
    isBeta && 'beta',
    xc?.[0],
    missing?.name.toLowerCase() ?? unitText,
    S.xc.hatches && xc?.[1] && 'hazard areas',
    source.current
  ]
    .filter(Boolean)
    .join(', ');
  return [short, unitText, isBeta && 'Beta', missing, lack, about, footer] as const;
}
export function Key() {
  /** The run of the values. It stays while another hour loads. */
  const source = useRef<string | null>(null);
  const id = shownLayer();
  if (!id) return null;
  const isXc = id === 'xc';
  const width = clamp(frame.w - 200, 128, 166);
  const cells = withRoom(cellsOf(id), width);
  const [short, unit, note, missing, lack, about, footer] = keyMeta(id, source);
  return (
    <button
      class="key"
      style={{ '--w': `${width}px` }}
      data-act="layers"
      data-slide="key"
      data-hold={about}
      data-wait={attr(lack?.state === 'loading')}
      data-blank={attr(missing)}
      aria-label={`${about}. Tap: all layers`}
    >
      <b>
        {short}
        {note && <small>{note}</small>}
        <small>{missing ? <Icon id={missing.icon} size="xs" /> : unit}</small>
      </b>
      <span
        class="key-colours"
        data-dark={attr(isXc && isSurfaceDark())}
        style={{ '--fade': String(S.map.opacity * drawn.layer.opacity) }}
      >
        {cells.map(({ color }, i) => (
          <i key={i} data-clear={attr(!color)} style={{ '--c': color ?? 'transparent' }} />
        ))}
      </span>
      <span class="key-steps">
        {cells.map(({ text }, i) => (
          <u key={i}>{text}</u>
        ))}
      </span>
      {footer && (
        <small class="key-source">
          <span data-pinned={attr(S.model)}>{footer}</span>
          {isXc && S.xc.hatches && (
            <em aria-hidden="true">
              <svg width="9" height="9">
                <path class="hatch" data-hazard="" d="M0 4 4 0M1 9 9 1M5 0 9 4M0 1 8 9" />
              </svg>
              {!S.model && width > 145 && <span>Hazard</span>}
            </em>
          )}
        </small>
      )}
    </button>
  );
}
