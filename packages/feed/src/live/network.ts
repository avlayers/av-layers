/** Requests to servers, and to the service worker that answers from the storage of the phone. */

/** No response. A separate class, because a programming error is also a `TypeError`. */
export class NoResponse extends TypeError {}

/** Set by the service worker: the server does not answer, and the phone does not have the file (apps/preview/src/platform/discovery.ts). */
const MISS_HEADER = 'x-av-miss';
/** Tiles of the map. An answer can be put together without some of them. */
const TILE = /\/data\//;

export interface Network {
  readonly fetch: typeof fetch;
  /** Number of map tiles that neither the server nor the phone had so far. */
  readonly missedTiles: () => number;
}
export function connectNetwork(outside: typeof fetch): Network {
  let missed = 0;
  return {
    missedTiles: () => missed,
    async fetch(...request) {
      let response: Response;
      try {
        response = await outside(...request);
      } catch (error) {
        throw error instanceof TypeError ? new NoResponse(error.message, { cause: error }) : error;
      }
      if (!response.headers.has(MISS_HEADER)) return response;
      const [to] = request;
      if (!TILE.test(to instanceof Request ? to.url : String(to))) throw new NoResponse('Not on the phone');
      missed++;
      return response;
    }
  };
}

/** No response, or a timeout. */
export const isNoResponse = (error: unknown): boolean =>
  error instanceof NoResponse ||
  (error instanceof Error &&
    (error.name === 'TimeoutError' || /deadline/i.test(error.message) || isNoResponse(error.cause)));
