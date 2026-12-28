/** The legend of the layer on the map. A tap opens the layer picker, a swipe the next layer. A model that the pilot has chosen is named. */
import { useRef } from 'preact/hooks';
import { lackOf, valueOf, type XcPolar } from '@av/feed';
import { clamp } from '@av/sky/math';
import { widthOf } from '@av/sky/svg';
import { colorAt, drawn, type Scale } from '@av/tokens';
import { Icon } from '@av/ui';
import { runText } from '../core/forecast.ts';
import { whyMissing } from '../core/lack.ts';
import { act } from '../core/run.ts';
import { frame, textScale } from '../core/size.ts';
import { S, shownLayer } from '../core/state.ts';
import { inSteps, slider } from '../core/touch.ts';
import { isSurfaceDark } from '../core/view.ts';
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
const XC_POLAR_NAME: Readonly<Record<XcPolar, string>> = {
  'pg-club': 'Club',
  'pg-sport': 'Sport',
  'pg-comp': 'Comp',
  'hang-glider': 'HG'
};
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
  const cells = (scale: Scale, text: (value: number) => string): Cell[] =>
    scale.steps.map((value, i, { length }) => {
      const isNumbered = scale.numbered?.includes(value) ?? (length <= MANY || i % 2 === 1);
      return { color: colorAt(scale, i), text: isNumbered ? text(value) : '' };
    });
  if (!down) return cells(up, tick);
  const below = cells(down, value => `−${bare(step(value))}`).reverse();
  return [...below, { color: null, text: '' }, ...cells(up, value => bare(step(value)))];
}
function xcSummary(
  approximate: boolean | undefined,
  fromName: string | undefined,
  isMissing: boolean
): { readonly mode: string; readonly footer: string | null } {
  const polar = XC_POLAR_NAME[S.xc.polar];
  const shape = S.xc.shape === 'triangle' ? 'triangle' : 'open';
  const mode = [shape, S.xc.window, polar, approximate ? 'coarse' : null].filter(Boolean).join(', ');
  if (isMissing) return { mode, footer: null };
  const glyph = S.xc.shape === 'triangle' ? 'Δ' : '→';
  const win = S.xc.window === 'day' ? 'Day' : 'Hr';
  const model = S.model && fromName ? ` · ${fromName}` : '';
  return { mode, footer: `${approximate ? '≈' : ''}${glyph} ${win} · ${polar}${model}` };
}
function keyFooter(id: Colour, xc: { readonly footer: string | null } | null, source: string | null): string | null {
  if (id === 'xc') return xc?.footer ?? null;
  return S.model ? source : null;
}
function keyAbout(
  id: Colour,
  name: string,
  note: string | null,
  xc: { readonly mode: string; readonly footer: string | null } | null,
  unitOrMissing: string,
  source: string | null
): string {
  const hazard = id === 'xc' && xc?.footer ? 'hazard areas' : null;
  return [name, note?.toLowerCase(), id === 'xc' ? xc?.mode : null, unitOrMissing, hazard, source]
    .filter(Boolean)
    .join(', ');
}
const KeyBar = ({ cells, isDark }: { readonly cells: readonly Cell[]; readonly isDark: boolean }) => (
  <>
    <span
      class="key-colours"
      data-dark={isDark ? '' : undefined}
      style={{ '--fade': String(S.map.opacity * drawn.layer.opacity) }}
    >
      {cells.map(({ color }, i) => (
        <i key={i} data-clear={color ? undefined : ''} style={{ '--c': color ?? 'transparent' }} />
      ))}
    </span>
    <span class="key-steps">
      {cells.map(({ text }, i) => (
        <u key={i}>{text}</u>
      ))}
    </span>
  </>
);
function keyMeta(id: Colour, source: { current: string | null }) {
  const { name, short = name, unit, isBeta } = LAYERS[id];
  const reading = layerReading(id);
  const lack = lackOf(reading);
  const missing = reading.state === 'blank' ? whyMissing(reading) : null;
  const field = valueOf(reading);
  const from = field?.from;
  if (from) source.current = runText(from);
  if (missing) source.current = null;
  const note = isBeta ? 'Beta' : null;
  const xc = id === 'xc' ? xcSummary(field?.approximate, from?.name, missing !== null) : null;
  const about = keyAbout(id, name, note, xc, missing?.name.toLowerCase() ?? unit(), source.current);
  const footer = keyFooter(id, xc, source.current);
  return { short, unit: unit(), note, missing, lack, about, footer };
}
export function Key() {
  /** The run of the values. It stays while another hour loads. */
  const source = useRef<string | null>(null);
  const id = shownLayer();
  if (!id) return null;
  const width = clamp(frame.w - 200, 128, 166);
  const cells = withRoom(cellsOf(id), width);
  const { short, unit, note, missing, lack, about, footer } = keyMeta(id, source);
  return (
    <button
      class="key"
      style={{ '--w': `${width}px` }}
      data-act="layers"
      data-slide="key"
      data-hold={about}
      data-wait={lack?.state === 'loading' ? '' : undefined}
      data-blank={missing ? '' : undefined}
      aria-label={`${about}. Tap: all layers`}
    >
      <b>
        {short}
        {note && <small>{note}</small>}
        <small>{missing ? <Icon id={missing.icon} size="xs" /> : unit}</small>
      </b>
      <KeyBar cells={cells} isDark={id === 'xc' && isSurfaceDark()} />
      {footer && (
        <small class="key-source">
          <span data-pinned={S.model ? '' : undefined}>{footer}</span>
          {id === 'xc' && !missing && (
            <em aria-hidden="true">
              <svg width="9" height="9" viewBox="0 0 9 9">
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
