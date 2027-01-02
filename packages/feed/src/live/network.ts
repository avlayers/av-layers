/** Requests to servers, and to the service worker that answers from the storage of the phone. Knows whether the forecast API answers. */

import { waitMs as pause } from '../retry.ts';

/** No response. A separate class, because a programming error is also a `TypeError`. */
export class NoResponse extends TypeError {}
/** The code of an `ApiError` of @av/client after its timeout. */
const LATE = 'deadline-exceeded';
/** No response, or a timeout. */
export const isNoResponse = (error: unknown): boolean =>
  error instanceof NoResponse ||
  (error instanceof Error &&
    (error.name === 'TimeoutError' || ('code' in error && error.code === LATE) || isNoResponse(error.cause)));

/** The client had no room for a request in its queue, or gave its place to another one. It can be sent again. */
export const isUnsent = (error: unknown): boolean =>
  error instanceof Error &&
  (error.name === 'AbortError' || ('code' in error && error.code === 'queue-full') || isUnsent(error.cause));

/** Pause before a request for which the client had no room, ms. */
const FULL_MS = 200;

/** Tries until the client has room, so a request that has not been sent does not count as failed. */
export async function onceSent<T>(signal: AbortSignal, load: () => Promise<T>): Promise<T> {
  for (;;) {
    try {
      return await load();
    } catch (error) {
      if (signal.aborted || !isUnsent(error)) throw error;
      await pause(FULL_MS, signal);
    }
  }
}

/** Set by the service worker (packages/packs/src/reply.ts): the phone has the answer, or neither the phone nor the server. */
const STORED_HEADER = 'x-av-device';
const MISS_HEADER = 'x-av-miss';
/** Its answer for terrain that neither the phone nor the server has. The answer of a server has headers. */
export const isMissedTerrain = ({ status, headers }: Response): boolean => status === 404 && ![...headers].length;
/** The list of models. The worker answers with the models of the saved areas if the server is slow. */
const LIST = /\/v1\/catalog$/;
/** Tiles of the map. An answer can be put together without some of them. */
const TILE = /\/data\//;
/** A missing optional tile degrades to the ordinary data source without tripping the connection state. */
const OPTIONAL_TILE = /\/(xc|launch-hours)\//;
/** Launch tiles of a run. A missing one is read again later (it throws), but says nothing about the connection: an area stores only some. */
const LAUNCH_TILE = /\/launches\/\d+\//;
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
  /** Whether a run is from the phone, because the server did not answer. */
  readonly setStored: (buildId: string, isStored: boolean) => void;
  /** Whether the last list of models was from the phone. */
  readonly isListStored: () => boolean;
  /** Number of map tiles that neither the server nor the phone had so far. */
  readonly missedTiles: () => number;
}
export function connectNetwork({ fetchImpl, api, onChange }: NetworkOptions): Network {
  const storedRuns = new Set<string>();
  let isListStored = false;
  let lostInARow = 0;
  let missed = 0;
  const isOnline = (): boolean =>
    (typeof navigator === 'undefined' || navigator.onLine !== false) && lostInARow < MAX_LOST;
  const count = (lost: number): void => {
    const was = isOnline();
    lostInARow = lost;
    if (isOnline() !== was) onChange();
  };
  /** Neither the phone nor the server has an answer. */
  const miss = (url: string): Response => {
    if (OPTIONAL_TILE.test(url)) return new Response(null, { status: 404, headers: { [MISS_HEADER]: '1' } });
    if (!LAUNCH_TILE.test(url)) count(lostInARow + 1);
    if (!TILE.test(url)) throw new NoResponse('Not on the phone');
    missed++;
    return new Response(null, { status: 404 });
  };
  return {
    isOnline,
    tryAgain: () => count(Math.min(lostInARow, MAX_LOST - 1)),
    setStored(buildId, isStored) {
      if (isStored) storedRuns.add(buildId);
      else storedRuns.delete(buildId);
    },
    isListStored: () => isListStored,
    missedTiles: () => missed,
    async fetch(to, init) {
      const url = to instanceof Request ? to.url : String(to);
      const isApi = url.startsWith(api);
      const isStored = isApi && [...storedRuns].some(id => url.includes(`/runs/${id}/`));
      let response: Response | null = null;
      try {
        response = await fetchImpl(to, init);
      } catch (error) {
        const lost = error instanceof TypeError ? new NoResponse(error.message, { cause: error }) : error;
        const isLost = isNoResponse(lost);
        if (!isStored || !isLost) {
          /* The short optional launch deadline says nothing about connectivity. */
          if (isApi && isLost && !url.includes('/launch-hours/')) count(lostInARow + 1);
          throw lost;
        }
      }
      if (!response || response.headers.has(MISS_HEADER)) return miss(url);
      if (!isApi) return response;
      const isFromPhone = response.headers.has(STORED_HEADER);
      if (!isFromPhone) count(0);
      if (LIST.test(url)) isListStored = isFromPhone;
      return response;
    }
  };
}
