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
  readonly act?: string;
  /** The one the pane is about. */
  readonly on?: boolean;
  /** Pixels beside its place. */
  readonly shift?: readonly [number, number];
  /** Does not count as a place names have to avoid. */
  readonly light?: boolean;
}
interface Tool {
  tap?(at: Pos): void;
  hold?(at: Pos): void;
  take?(mark: string | null, at: Pos): MapDrag | null;
  /** On the sheet of lines, under the wind; and on the top sheet, over it. */
  under?(stage: Stage, c: CanvasRenderingContext2D): void;
  over?(stage: Stage, c: CanvasRenderingContext2D): void;
  marks?(): readonly Extra[];
  /** A tap on a launch, when it means something else than opening it. */
  launch?(id: string, at: Pos): void;
}
const tools = new Map<Pane, Tool>();
export const tool = (pane: Pane, is: Tool): void => {
  tools.set(pane, is);
};
export const openTool = (): Tool | null => (S.pane && !S.full ? (tools.get(S.pane) ?? null) : null);
