/** What an open pane adds to the map: marks, drawing on the sheets, its own meaning for a tap, things a finger can take along. */
import type { MapDrag, Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import { S, type Pane } from '../core/state.ts';

/** A mark that is not a launch: you, a landing, a turnpoint, a station. */
export interface Extra {
  readonly id: string;
  readonly at: Pos;
  readonly kind: 'me' | 'was' | 'landing' | 'place' | 'turn' | 'middle' | 'goal' | 'note' | 'station';
  /** The sign inside, as SVG text or plain letters. */
  readonly art?: string;
  readonly text?: string;
  readonly label?: string;
  readonly labelLeft?: boolean;
  readonly name: string;
  /** What a tap does; null where the mark is there to be read, or taken along. */
  readonly act: string | null;
  /** The one the pane is about. */
  readonly on?: boolean;
  /** Pixels beside its place. */
  readonly shift?: readonly [number, number];
  /** Pixels to every side that labels and names keep free of; without a word those of a turnpoint. */
  readonly room?: number;
}
interface Tool {
  /** A finger on the ground: a tap, and one that waits. */
  tap?(at: Pos): void;
  hold?(at: Pos): void;
  /** It asks for places: a launch does not open, it is one of them. */
  readonly picks?: boolean;
  /** What a finger takes along: from the mark with this id, or from bare ground. */
  take?(mark: string | null, at: Pos): MapDrag | null;
  /** On the sheet of lines, under the wind; and on the top sheet, over it. */
  under?(stage: Stage, c: CanvasRenderingContext2D): void;
  over?(stage: Stage, c: CanvasRenderingContext2D): void;
  marks?(): readonly Extra[];
}
const tools = new Map<Pane, Tool>();
export const tool = (pane: Pane, is: Tool): void => {
  tools.set(pane, is);
};
export const openTool = (): Tool | null => (S.pane && !S.full ? (tools.get(S.pane) ?? null) : null);
/** What a tap on the mark of a place does. */
export const opening = (at: Pos, otherwise = `here:${at.join()}`): string =>
  openTool()?.picks ? `tap:${at.join()}` : otherwise;
