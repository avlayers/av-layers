/** The connected feed, and the version of its data. */
import { valueOf, waitingFeed, type Choice, type Feed, type Run } from '@av/feed';
import { render } from './frames.ts';
import { middle, S } from './state.ts';

let connected: Feed | null = null;
let disconnect = (): void => {};
let version = 0;
/** Changes with the data, with the clock of the place and with the settings of another window. A cached result is valid for one version. */
export const dataVersion = (): number => version;
export function invalidate(): void {
  version++;
}
/** Connects a feed and draws whenever its data change. */
export function connect(next: Feed): void {
  finishDraw?.();
  disconnect();
  connected = next;
  const redraw = (): void => {
    invalidate();
    render();
  };
  disconnect = next.subscribe(redraw);
  redraw();
}
export function feed(): Feed {
  if (!connected) throw new Error('No feed is connected');
  return connected;
}
/** Whether the last request got an answer. */
export const isOnline = (): boolean => feed().online;
/** Whether this is the demo, with invented data. */
export const isInvented = (): boolean => feed().invented === true;
/** The runs of the models that cover the open launch, or the centre of the map: not those at the start of a glide or a route. */
export const runsAtMiddle = (): readonly Run[] => valueOf(feed().runs(middle())) ?? [];
/** The whole map, and the hours of the view in the time bar. */
type Part = 'map' | 'bars';
const held = new Set<Part>();
/** Holds back the data of a part, which keeps the connection free for the rest. */
export function hold(part: Part, is: boolean): void {
  if (is === held.has(part)) return;
  if (is) held.add(part);
  else held.delete(part);
  invalidate();
  render();
}
export const isHeld = (part: Part): boolean => held.has(part);
const waiting = waitingFeed();
/** The feed for the data of the whole map. */
export const viewFeed = (): Feed => (isHeld('map') ? waiting : feed());
/** Page updates coalesced into one map frame share its demand. Only the last reader finishes the draw. */
let finishDraw: (() => void) | undefined;
export function drawScreen(draw: (finish: () => void) => void): void {
  if (!finishDraw) {
    const source = feed();
    source.beginDraw(S.scrub ? S.t : undefined);
    const finish = () => {
      if (finish !== finishDraw) return;
      finishDraw = undefined;
      source.endDraw();
    };
    finishDraw = finish;
  }
  const finish = finishDraw;
  try {
    draw(finish);
  } catch (error) {
    finish();
    throw error;
  }
}
/** The selected model. */
export const chosen = (): Choice => ({ model: S.model });
/** Whether forecasts can be saved for offline use. */
export const canSaveAreas = (): boolean => feed().savesAreas;
