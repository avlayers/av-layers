/** What a pane adds to the map: marks, drawings, its time, and its own handling of taps and drags. */
import type { MapDrag, Room, Stage } from '@av/map';
import type { Pos } from '@av/pilot';
import type { DrawingParts } from '@av/sky/svg';
import {
  dayOf,
  heldToDay,
  isWide,
  nearestHour,
  placeText,
  S,
  shownHour,
  shownT,
  type Command,
  type Pane
} from '@av/state';
import type { IconName } from '@av/tokens/icons';

/** A mark other than a launch: your position, a turnpoint, a goal. */
export interface Extra {
  readonly id: string;
  readonly at: Pos;
  readonly kind: 'me' | 'was' | 'place' | 'centre' | 'turn' | 'middle' | 'goal' | 'note' | 'wing';
  /** A drawing, or text. */
  readonly art?: DrawingParts;
  readonly text?: string;
  readonly label?: string;
  readonly name: string;
  /** Command of a tap; null if there is none. */
  readonly act: Command | null;
  /** Selected in the pane. */
  readonly on?: boolean;
  /** Offset from its place, px. */
  readonly shift?: readonly [number, number];
  /** Of a pane below the open one: touches go to the map. */
  readonly isBelow?: true;
  /** Half the size of the area without labels, px. The default is that of a turnpoint. */
  readonly room?: number;
}
interface Tool {
  /** A tap on the map, or on the mark of a launch. */
  tap?(at: Pos): void;
  /** Takes a place whose forecast is open over the pane, for example as a turnpoint. */
  readonly offer?: { readonly icon: IconName; readonly label: string; take(at: Pos): void };
  /** What a drag moves that starts on the mark with this id, or on the map. */
  take?(mark: string | null, at: Pos): MapDrag | null;
  /** The time of the map, if it is not the one of the time bar; else null. */
  time?(): number | null;
  /** Its places that stay in sight when the pane grows. */
  keeps?(): readonly Pos[];
  /** Draws below the wind, and above everything else, where there is room. */
  under?(stage: Stage): void;
  over?(stage: Stage, c: CanvasRenderingContext2D, room: Room): void;
  marks?(): readonly Extra[];
}
const tools = new Map<Pane, Tool>();
export const tool = (pane: Pane, is: Tool): void => {
  tools.set(pane, is);
};
/** Tools of the panes on the map, from the bottom up. A route replaces the glide it was made of. */
function toolsNow(): readonly (Tool | null)[] {
  const panes = [...S.paneHistory.map(({ pane }) => pane), S.pane];
  const seen = panes.filter((pane, i) => pane !== 'glide' || !panes.includes('route', i));
  return seen.map(pane => (pane && tools.get(pane)) ?? null);
}
/** The tool that handles the map. */
export const openTool = (): Tool | null => toolsNow().at(-1) ?? null;
/** The tools of the panes below it. What they draw stays on the map. */
export const toolsBelow = (): readonly Tool[] =>
  toolsNow()
    .slice(0, -1)
    .filter(one => one !== null);
/** What the pane below can do with the open place; null if it is no such pane. */
export const offerBelow = (): Tool['offer'] | null => toolsNow().at(-2)?.offer ?? null;
/** Command of a tap on the mark of a place. */
export const opening = (at: Pos, otherwise: Command = `here:${placeText(at)}`): Command =>
  openTool()?.tap ? `tap:${placeText(at)}` : otherwise;

/** What a tap on the map or on a mark does. On a phone the layer picker covers the pane that would show it, so the first tap only closes it. */
export const pickerCoversTool = (): boolean => S.isPicking && !isWide();
export const tapFor = <T extends string>(command: T): T | Command => (pickerCoversTool() ? 'layers' : command);

const ownTime = (): number | null => openTool()?.time?.() ?? null;
/** The time bar travels past the last and first hours as it rolls into morning. The map stays within them. */
export const mapMoment = (): number => ownTime() ?? (S.play ? dayOf(S.t) * 24 + heldToDay(shownHour()) : shownT());
export function mapHour(): number {
  const t = ownTime();
  return t === null ? S.t : nearestHour(t);
}
