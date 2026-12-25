/** Launches and other marks as buttons over the map, for touch, keyboard and screen readers. */
import type { PlacedMark } from '@av/map';
import { callText } from '@av/pilot';
import { Mark, Svg } from '@av/ui';
import { markOf } from '../core/assessment.ts';
import type { Shown } from './launches.ts';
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
  readonly side: 'left' | 'right' | null;
}
const px = (value: number): string => `${value.toFixed(1)}px`;

/** The Tab key stops at this many launches. The list of launches has all of them. */
const STOPS = 12;
interface LaunchProps extends LaunchMark {
  readonly isOpen: boolean;
  readonly isStop: boolean;
}
function Launch({ shown, placed, value, isOpen, isStop }: LaunchProps) {
  const { spot, assessment } = shown;
  const { form, side, max } = placed;
  const { call } = assessment;
  return (
    <button
      class="mark-pin"
      data-mark={opening(spot.at, `pin:${spot.id}`)}
      data-id={spot.id}
      data-form={form}
      data-side={side}
      tabIndex={isStop ? undefined : -1}
      aria-current={isOpen ? 'true' : undefined}
      aria-label={`${spot.name}, ${callText(call)}${value ? `, ${value}` : ''}`}
      style={{ '--x': px(placed.x), '--y': px(placed.y) }}
    >
      <i>
        <Mark kind={markOf(call)} size={form === 'full' ? 'lg' : 'sm'} soft={call.soft} />
        {form === 'value' && <b>{value}</b>}
      </i>
      {side && <span style={max === undefined ? undefined : { '--max-width': px(max) }}>{spot.name}</span>}
    </button>
  );
}
function Other({ extra: { id, act, kind, on, name, art, text, label }, x, y, side }: PlacedExtra) {
  const Tag = act === null ? 'span' : 'button';
  return (
    <Tag
      class="mark-pin"
      role={act === null ? 'img' : undefined}
      data-mark={act ?? ''}
      data-id={id}
      data-kind={kind}
      data-side={side}
      aria-current={on ? 'true' : undefined}
      aria-label={name}
      style={{ '--x': px(x), '--y': px(y) }}
    >
      <i>{art ? <Svg of={art} /> : text}</i>
      {side && <span>{label}</span>}
    </Tag>
  );
}
interface MarksProps {
  readonly launches: readonly LaunchMark[];
  readonly extras: readonly PlacedExtra[];
  /** The launch of the open pane. */
  readonly open: string | undefined;
}
export const Marks = ({ launches, extras, open }: MarksProps) => (
  <>
    {launches.map((mark, i) => (
      <Launch key={mark.shown.spot.id} {...mark} isOpen={mark.shown.spot.id === open} isStop={i < STOPS} />
    ))}
    {extras.map(one => (
      <Other key={one.extra.id} {...one} />
    ))}
  </>
);
