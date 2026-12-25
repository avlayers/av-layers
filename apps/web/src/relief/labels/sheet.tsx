/** The labels over the 3D view. They do not overlap each other or the buttons. */
import type { ComponentChildren } from 'preact';
import { Room, type Rect } from '@av/map';
import type { FrameContext } from '@av/map/relief';
import type { Pos, Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import { Svg } from '@av/ui';

type Point = readonly [x: number, y: number];
interface LabelStyle {
  readonly verdict?: Verdict | undefined;
  /** Step of a climb rate, for its colour. */
  readonly lift?: string;
  /** Centred on its place, not right of it. */
  readonly isMiddle?: boolean;
}
interface Pin {
  readonly id: string;
  readonly at: Pos;
  readonly z: number;
  readonly art: string;
  readonly name: string;
  readonly act: string;
  readonly kind?: string;
}
/** Height of the strip at the bottom that is under the pane, px. */
const FOOT = 18;
/** Half the size of a pin, px. */
const PIN = 15;

export class LabelSheet {
  readonly context: FrameContext;
  readonly room: Room;
  readonly children: ComponentChildren[] = [];
  constructor(context: FrameContext, blocked: readonly Rect[]) {
    this.context = context;
    this.room = new Room(blocked);
  }
  at(at: Pos, z: number): Point | null {
    const point = this.context.toScreen(this.context.world.toPoint(...at, z));
    return point && [point[0], point[1]];
  }
  label(id: string, [x, y]: Point, kind: string, content: ComponentChildren, style: LabelStyle = {}): void {
    const { verdict, lift, isMiddle } = style;
    this.children.push(
      <span
        key={id}
        class="relief-label"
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
  /** A mark with a command. */
  pin({ id, at, z, art, name, act, kind }: Pin): void {
    const { context, room } = this;
    const point = this.at(at, z);
    if (!point || point[1] > context.h - FOOT) return;
    const [x, y] = point;
    room.take([x - PIN, y - PIN, x + PIN, y + PIN]);
    this.children.push(
      <button
        key={id}
        class="mark-pin"
        data-act={act}
        data-kind={kind}
        data-dim={context.isHidden(context.world.toPoint(...at, z)) ? '' : undefined}
        aria-label={name}
        style={{ '--x': `${f(x)}px`, '--y': `${f(y)}px` }}
      >
        <i>
          <Svg of={art} />
        </i>
      </button>
    );
  }
}
