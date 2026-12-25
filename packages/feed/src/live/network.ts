/** Requests to servers, and to the service worker that answers from the storage of the phone. Knows whether the forecast API answers. */

/** No response. A separate class, because a programming error is also a `TypeError`. */
export class NoResponse extends TypeError {}
/** No response, or a timeout. */
export const isNoResponse = (error: unknown): boolean =>
  error instanceof NoResponse ||
  (error instanceof Error &&
    (error.name === 'TimeoutError' || /deadline/i.test(error.message) || isNoResponse(error.cause)));

/** Set by the service worker (apps/preview/src/platform/discovery.ts): the phone has the answer, or neither the phone nor the server. */
const STORED_HEADER = 'x-av-device';
const MISS_HEADER = 'x-av-miss';
/** Tiles of the map. An answer can be put together without some of them. */
const TILE = /\/data\//;
/** The app counts as offline after this number of requests in a row without a response. */
const MAX_LOST = 3;

interface NetworkOptions {
  readonly fetchImpl: typeof fetch;
  /** Address of the forecast API. Other hosts do not count for the connection. */
  readonly api: string;
  /** Called when the app goes offline or online. */
  readonly onChange: () => void;
}
export interface Network {
  readonly fetch: typeof fetch;
  /** False while the browser reports no connection, or while the API does not answer. */
  readonly isOnline: () => boolean;
  /** Counts as online until the next request without a response. */
  readonly tryAgain: () => void;
  /** Number of map tiles that neither the server nor the phone had so far. */
  readonly missedTiles: () => number;
}
export function connectNetwork({ fetchImpl, api, onChange }: NetworkOptions): Network {
  let lostInARow = 0;
  let missed = 0;
  const isOnline = (): boolean =>
    (typeof navigator === 'undefined' || navigator.onLine !== false) && lostInARow < MAX_LOST;
  const count = (lost: number): void => {
    const was = isOnline();
    lostInARow = lost;
    if (isOnline() !== was) onChange();
  };
  return {
    isOnline,
    tryAgain: () => count(Math.min(lostInARow, MAX_LOST - 1)),
    missedTiles: () => missed,
    async fetch(...request) {
      const [to] = request;
      const url = to instanceof Request ? to.url : String(to);
      const isApi = url.startsWith(api);
      let response: Response;
      try {
        response = await fetchImpl(...request);
      } catch (error) {
        const lost = error instanceof TypeError ? new NoResponse(error.message, { cause: error }) : error;
        if (isApi && isNoResponse(lost)) count(lostInARow + 1);
        throw lost;
      }
      const { headers } = response;
      if (headers.has(MISS_HEADER)) {
        count(lostInARow + 1);
        if (!TILE.test(url)) throw new NoResponse('Not on the phone');
        missed++;
      } else if (isApi && !headers.has(STORED_HEADER)) count(0);
      return response;
    }
  };
}
