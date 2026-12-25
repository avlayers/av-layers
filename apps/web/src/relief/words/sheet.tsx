/** The sheet over the picture: signs and words at their places, none on another and none under a button. */
import type { ComponentChildren } from 'preact';
import { Room, type Rect } from '@av/map';
import type { Kit } from '@av/map/relief';
import type { Pos, Verdict } from '@av/pilot';
import { f } from '@av/sky/math';
import { Svg } from '@av/ui';

type Point = readonly [x: number, y: number];
interface WordStyle {
  readonly verdict?: Verdict | undefined;
  readonly color?: string;
  /** Stands around its place instead of beside it. */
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
/** Pins lower than this over the bottom of the picture lie under the pane, px. */
const FOOT = 18;
/** Half of a pin, px. */
const PIN = 15;

export class Sheet {
  readonly kit: Kit;
  readonly room: Room;
  readonly children: ComponentChildren[] = [];
  constructor(kit: Kit, blocked: readonly Rect[]) {
    this.kit = kit;
    this.room = new Room(blocked);
  }
  /** Where a place in the air is on the screen. */
  at(at: Pos, z: number): Point | null {
    const point = this.kit.screen(this.kit.world.at(...at, z));
    return point && [point[0], point[1]];
  }
  word(id: string, [x, y]: Point, kind: string, words: ComponentChildren, style: WordStyle = {}): void {
    const { verdict, color, isMiddle } = style;
    this.children.push(
      <span
        key={id}
        class="relief-word"
        data-kind={kind}
        data-tone={verdict === 'ok' ? undefined : verdict}
        data-middle={isMiddle ? '' : undefined}
        style={{ '--x': `${f(x)}px`, '--y': `${f(y)}px`, '--c': color }}
      >
        {words}
      </span>
    );
  }
  /** A sign that can be tapped. */
  pin({ id, at, z, art, name, act, kind }: Pin): void {
    const { kit, room } = this;
    const point = this.at(at, z);
    if (!point || point[1] > kit.h - FOOT) return;
    const [x, y] = point;
    room.take([x - PIN, y - PIN, x + PIN, y + PIN]);
    this.children.push(
      <button
        key={id}
        class="mark-pin"
        data-act={act}
        data-kind={kind}
        data-dim={kit.hidden(kit.world.at(...at, z)) ? '' : undefined}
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
