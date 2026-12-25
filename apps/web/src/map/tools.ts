/** What a pane adds to the map while it is open: marks, drawings, and its own handling of taps and drags. */
import type { MapDrag, Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import { S, type Pane } from '../core/state.ts';

/** A mark other than a launch: your position, a landing, a turnpoint, a station. */
export interface Extra {
  readonly id: string;
  readonly at: Pos;
  readonly kind: 'me' | 'was' | 'landing' | 'place' | 'turn' | 'middle' | 'goal' | 'note' | 'station';
  /** SVG, or text. */
  readonly art?: string;
  readonly text?: string;
  readonly label?: string;
  readonly labelLeft?: boolean;
  readonly name: string;
  /** Command of a tap; null if there is none. */
  readonly act: string | null;
  /** Selected in the pane. */
  readonly on?: boolean;
  /** Offset from its place, px. */
  readonly shift?: readonly [number, number];
  /** Half the size of the area without labels, px. The default is that of a turnpoint. */
  readonly room?: number;
}
interface Tool {
  /** A tap and a long press on the map. */
  tap?(at: Pos): void;
  hold?(at: Pos): void;
  /** A tap on a launch picks it instead of opening it. */
  readonly picks?: boolean;
  /** What a drag moves that starts on the mark with this id, or on the map. */
  take?(mark: string | null, at: Pos): MapDrag | null;
  /** Draws below the wind, and above it. */
  under?(stage: Stage, c: CanvasRenderingContext2D): void;
  over?(stage: Stage, c: CanvasRenderingContext2D): void;
  marks?(): readonly Extra[];
}
const tools = new Map<Pane, Tool>();
export const tool = (pane: Pane, is: Tool): void => {
  tools.set(pane, is);
};
export const openTool = (): Tool | null => (S.pane && !S.full ? (tools.get(S.pane) ?? null) : null);
/** Command of a tap on the mark of a place. */
export const opening = (at: Pos, otherwise = `here:${at.join()}`): string =>
  openTool()?.picks ? `tap:${at.join()}` : otherwise;
