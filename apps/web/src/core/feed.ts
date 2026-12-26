/** The connected feed, and the version of its data. */
import type { Choice, Feed } from '@av/feed';
import { render } from './frames.ts';
import { S } from './state.ts';

let connected: Feed | null = null;
let disconnect = (): void => {};
let version = 0;
/** Changes with the data and with the limits. A cached result is valid for one version. */
export const dataVersion = (): number => version;
export function invalidate(): void {
  version++;
}
/** Connects a feed and draws whenever its data change. */
export function connect(next: Feed): void {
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
/** Call it before every draw of the whole page: the feed keeps what the draw reads. */
export const beginDraw = (): void => feed().beginDraw();
/** The selected model. */
export const chosen = (): Choice => ({ model: S.model });
/** Whether forecasts can be saved for offline use. */
export const canSaveAreas = (): boolean => feed().areas().state !== 'blank';
