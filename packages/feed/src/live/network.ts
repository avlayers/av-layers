/** Requests to servers. */

/** No response. A separate class, because a programming error is also a `TypeError`. */
export class NoResponse extends TypeError {}

export const checkedFetch =
  (outside: typeof fetch): typeof fetch =>
  async (...request) => {
    try {
      return await outside(...request);
    } catch (error) {
      throw error instanceof TypeError ? new NoResponse(error.message, { cause: error }) : error;
    }
  };

/** No response, or a timeout. */
export const isNoResponse = (error: unknown): boolean =>
  error instanceof NoResponse ||
  (error instanceof Error &&
    (error.name === 'TimeoutError' || /deadline/i.test(error.message) || isNoResponse(error.cause)));
