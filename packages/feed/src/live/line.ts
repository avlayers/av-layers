/** The line to the outside. */

/** Nobody answered. A kind of its own: a mistake in the program is a `TypeError` as well. */
export class Unheard extends TypeError {}

export const overLine =
  (outside: typeof fetch): typeof fetch =>
  async (...request) => {
    try {
      return await outside(...request);
    } catch (error) {
      throw error instanceof TypeError ? new Unheard(error.message, { cause: error }) : error;
    }
  };

/** Nobody answered, or not in time. */
export const isLost = (error: unknown): boolean =>
  error instanceof Unheard ||
  (error instanceof Error && (error.name === 'TimeoutError' || /deadline/i.test(error.message) || isLost(error.cause)));
