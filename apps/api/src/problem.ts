/** A failed request: `handleError` answers it as `application/problem+json` with this status and code. */
export class Problem extends Error {
  constructor(
    readonly status: number,
    readonly code: string,
    detail: string
  ) {
    super(detail);
  }
}

export function fail(status: number, code: string, detail: string): never {
  throw new Problem(status, code, detail);
}
