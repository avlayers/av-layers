/** Launches and other marks as buttons over the map, for touch, keyboard and screen readers. */
import type { ComponentChildren } from 'preact';
import type { LabelPlace } from '@av/map';
import { markOf } from '@av/state/view';
import type { MarkSize } from '@av/tokens';
import { Mark, Svg } from '@av/ui';
import { TAB_STOPS } from './launches.ts';
import type { LaunchMark } from './launchmarks.ts';
import { opening, type Extra } from './tools.ts';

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

/** Signs stay small so that they do not hide the map. The chosen launch has a larger one. */
const sizeOf = ({ placed, ring }: LaunchMark): MarkSize => {
  if (ring) return 'md';
  return placed.form === 'dot' ? 'xs' : 'sm';
};

function Launch({ mark, isStop }: { readonly mark: LaunchMark; readonly isStop: boolean }) {
  const { spot, call, placed, value, note, spoken, ring } = mark;
  const { form, label } = placed;
  return (
    <button
      class="mark-pin"
      data-mark={opening(spot.at, `pin:${spot.id}`)}
      data-id={spot.id}
      data-form={form}
      data-side={label?.side}
      tabIndex={isStop ? undefined : -1}
      data-bars={ring === 'bars' ? '' : undefined}
      aria-current={ring === 'open' ? 'true' : undefined}
      aria-label={spoken}
      style={{ '--x': px(placed.x), '--y': px(placed.y) }}
    >
      <i>
        {form !== 'point' && <Mark kind={markOf(call)} size={sizeOf(mark)} soft={call.soft} />}
        {form === 'value' && <b>{value}</b>}
      </i>
      {label && (
        <Label at={label}>
          {spot.name}
          {note && <small>{note}</small>}
        </Label>
      )}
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
}
export const Marks = ({ launches, extras }: MarksProps) => (
  <>
    {launches.map((mark, i) => (
      <Launch key={mark.spot.id} mark={mark} isStop={i < TAB_STOPS} />
    ))}
    {extras.map(one => (
      <Other key={one.extra.id} {...one} />
    ))}
  </>
);
