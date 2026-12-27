/** Launches and other marks as buttons over the map, for touch, keyboard and screen readers. */
import type { ComponentChildren } from 'preact';
import type { LabelPlace, PlacedMark } from '@av/map';
import { callText } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import { shownLayer } from '../core/state.ts';
import { TAB_STOPS, type Shown } from './launches.ts';
import { LAYERS, withUnit } from './layers.ts';
import { opening, type Extra } from './tools.ts';

export interface LaunchMark {
  readonly shown: Shown;
  readonly placed: PlacedMark;
  /** Of the coloured layer. */
  readonly value: string | null;
}
export interface PlacedExtra {
  readonly extra: Extra;
  readonly x: number;
  readonly y: number;
  readonly label: LabelPlace | null;
}
const px = (value: number): string => `${value.toFixed(1)}px`;
const Label = ({ at: { from, max }, children }: { readonly at: LabelPlace; readonly children: ComponentChildren }) => (
  <span data-cut={max && ''} style={{ '--from': px(from), '--max-width': max && px(max) }}>
    {children}
  </span>
);

interface LaunchProps extends LaunchMark {
  readonly isOpen: boolean;
  readonly hasBars: boolean;
  readonly isStop: boolean;
}
function Launch({ shown, placed, value, isOpen, hasBars, isStop }: LaunchProps) {
  const { spot, assessment } = shown;
  const { form, label } = placed;
  const { call } = assessment;
  const layer = shownLayer();
  const spokenValue = layer && value ? `${LAYERS[layer].name} ${withUnit(layer, value)}` : '';
  return (
    <button
      class="mark-pin"
      data-mark={opening(spot.at, `pin:${spot.id}`)}
      data-id={spot.id}
      data-form={form}
      data-side={label?.side}
      tabIndex={isStop ? undefined : -1}
      data-bars={hasBars ? '' : undefined}
      aria-current={isOpen ? 'true' : undefined}
      aria-label={[spot.name, callText(call), spokenValue].filter(Boolean).join(', ')}
      style={{ '--x': px(placed.x), '--y': px(placed.y) }}
    >
      <i>
        {form !== 'point' && <Mark kind={markOf(call)} size={form === 'full' ? 'lg' : 'sm'} soft={call.soft} />}
        {form === 'value' && <b>{value}</b>}
      </i>
      {label && <Label at={label}>{spot.name}</Label>}
    </button>
  );
}
function Other({ extra: { id, act, kind, on, name, art, text, label: words, isBelow }, x, y, label }: PlacedExtra) {
  const Tag = act === null ? 'span' : 'button';
  return (
    <Tag
      class="mark-pin"
      role={act === null ? 'img' : undefined}
      data-mark={isBelow ? undefined : (act ?? '')}
      data-id={id}
      data-kind={kind}
      data-side={label?.side}
      aria-current={on ? 'true' : undefined}
      aria-label={name}
      style={{ '--x': px(x), '--y': px(y) }}
    >
      <i>{art ? <Svg of={art} /> : text}</i>
      {label && <Label at={label}>{words}</Label>}
    </Tag>
  );
}
interface MarksProps {
  readonly launches: readonly LaunchMark[];
  readonly extras: readonly PlacedExtra[];
  /** The launch of the open pane, and without one the launch whose hours the time bar has. */
  readonly open: string | undefined;
  readonly bars: string | undefined;
}
export const Marks = ({ launches, extras, open, bars }: MarksProps) => (
  <>
    {launches.map((mark, i) => {
      const { id } = mark.shown.spot;
      return <Launch key={id} {...mark} isOpen={id === open} hasBars={id === bars} isStop={i < TAB_STOPS} />;
    })}
    {extras.map(one => (
      <Other key={one.extra.id} {...one} />
    ))}
  </>
);
