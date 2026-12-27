/** The labels over the 3D view. They do not overlap each other or the buttons. */
import type { ComponentChildren } from 'preact';
import { Room, type Covers, type Rect } from '@av/map';
import type { FrameContext } from '@av/map/relief';
import type { Pos, Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import { Svg } from '@av/ui';
import { tapFor, type Extra } from '../../map/tools.ts';

type Point = readonly [x: number, y: number];
interface LabelStyle {
  readonly verdict?: Verdict | undefined;
  /** Step of a climb rate, for its colour. */
  readonly lift?: string;
  /** Centred on its place, not right of it. */
  readonly isMiddle?: boolean;
}
interface Pin extends Pick<Extra, 'id' | 'at' | 'art' | 'text' | 'name' | 'on' | 'act'> {
  readonly z: number;
  readonly kind?: Extra['kind'];
  /** A dot, or the round mark. */
  readonly form?: 'dot' | undefined;
  /** The Tab key passes it. */
  readonly isPassed?: boolean;
}
/** Height of the strip at the bottom that is under the pane, px. */
const FOOT = 18;
/** Half the size of a pin, px. */
const PIN = 15;

export class LabelSheet {
  readonly context: FrameContext;
  readonly room: Room;
  readonly children: ComponentChildren[] = [];
  constructor(context: FrameContext, covers: Covers) {
    this.context = context;
    this.room = new Room(covers);
  }
  at(at: Pos, z: number): Point | null {
    const point = this.context.toScreen(this.context.world.toPoint(...at, z));
    return point && [point[0], point[1]];
  }
  /** Not for screen readers: the open pane has the same values with their names. */
  label(id: string, [x, y]: Point, kind: string, content: ComponentChildren, style: LabelStyle = {}): void {
    const { verdict, lift, isMiddle } = style;
    this.children.push(
      <span
        key={id}
        class="relief-label"
        aria-hidden="true"
        data-kind={kind}
        data-verdict={verdict === 'ok' || verdict === 'unknown' ? undefined : verdict}
        data-lift={lift}
        data-middle={isMiddle ? '' : undefined}
        style={{ '--x': `${f(x)}px`, '--y': `${f(y)}px` }}
      >
        {content}
      </span>
    );
  }
  /** A mark, as on the flat map. */
  pin({ id, at, z, art, text, name, act, kind, on, form, isPassed = false }: Pin): void {
    const { context, room } = this;
    const point = this.at(at, z);
    if (!point || point[1] > context.h - FOOT) return;
    const [middle, y] = point;
    const around = (px: number): Rect => [px - PIN, y - PIN, px + PIN, y + PIN];
    /* a note about a place with a mark stands left of it */
    const x = kind === 'note' && !room.free(around(middle)) ? middle - 2 * PIN - 4 : middle;
    room.take(around(x));
    const Tag = act === null ? 'span' : 'button';
    this.children.push(
      <Tag
        key={id}
        class="mark-pin"
        role={act === null ? 'img' : undefined}
        tabIndex={isPassed ? -1 : undefined}
        data-act={act === null ? undefined : tapFor(act)}
        data-kind={kind}
        data-form={form}
        data-dim={context.isHidden(context.world.toPoint(...at, z)) ? '' : undefined}
        aria-current={on ? 'true' : undefined}
        aria-label={name}
        style={{ '--x': `${f(x)}px`, '--y': `${f(y)}px` }}
      >
        <i>{art ? <Svg of={art} /> : text}</i>
      </Tag>
    );
  }
}
