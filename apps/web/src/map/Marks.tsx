/** Launches and other marks as real buttons over the map, so a keyboard and a screen reader reach them. */
import type { PlacedMark } from '@av/map';
import { sayCall } from '@av/pilot';
import { markSvg, Svg } from '@av/ui';
import { kindOf } from '../core/world.ts';
import type { Shown } from './launches.ts';
import { opening, type Extra } from './tools.ts';

/** A launch with its mark, and what the layer on the map says there. */
export interface LaunchMark {
  readonly shown: Shown;
  readonly placed: PlacedMark;
  readonly value: string | null;
}
export interface PlacedExtra {
  readonly extra: Extra;
  readonly x: number;
  readonly y: number;
  readonly side: 'left' | 'right' | null;
}
const px = (value: number): string => `${value.toFixed(1)}px`;
const FULL_PX = 29;
const SMALL_PX = 17;

/** The keyboard stops at this many launches, the most useful ones; the list of launches has them all. */
const STOPS = 12;
interface LaunchProps extends LaunchMark {
  readonly isOpen: boolean;
  readonly isStop: boolean;
}
function Launch({ shown, placed, value, isOpen, isStop }: LaunchProps) {
  const { spot, look } = shown;
  const { form, side, most } = placed;
  const { call } = look;
  return (
    <button
      class="mark-pin"
      data-mark={opening(spot.at, `pin:${spot.id}`)}
      data-id={spot.id}
      data-form={form}
      data-side={side}
      tabIndex={isStop ? undefined : -1}
      aria-current={isOpen ? 'true' : undefined}
      aria-label={`${spot.name}, ${sayCall(call)}${value ? `, ${value}` : ''}`}
      style={{ '--x': px(placed.x), '--y': px(placed.y) }}
    >
      <i>
        <Svg of={markSvg(kindOf(call), form === 'full' ? FULL_PX : SMALL_PX, call.soft)} />
        {form === 'value' && <b>{value}</b>}
      </i>
      {side && <span style={most === undefined ? undefined : { '--most': px(most) }}>{spot.name}</span>}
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
  /** The launch the pane is about. */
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
