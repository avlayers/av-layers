/** Shared contract for browser error reports sent to `POST /v1/events/client-error`. */
export const CLIENT_ERROR_PATH = '/v1/events/client-error';

export const CLIENT_ERROR_MAX_BYTES = 2048;
export const CLIENT_ERROR_MAX_REVISION = 64;
export const CLIENT_ERROR_MAX_MESSAGE = 200;
export const CLIENT_ERROR_MAX_STACK = 512;
export const CLIENT_ERROR_MAX_FRAMES = 8;

export const CLIENT_ERROR_APPS = ['preview', 'launches', 'web'] as const;
export const CLIENT_ERROR_KINDS = ['start', 'chunk', 'webgl', 'error'] as const;
export const CLIENT_ERROR_BROWSERS = ['safari', 'chrome', 'firefox', 'edge', 'other'] as const;

export type ClientErrorApp = (typeof CLIENT_ERROR_APPS)[number];
export type ClientErrorKind = (typeof CLIENT_ERROR_KINDS)[number];
export type ClientErrorBrowser = (typeof CLIENT_ERROR_BROWSERS)[number];

export interface ClientErrorReport {
  readonly kind: ClientErrorKind;
  readonly app: ClientErrorApp;
  readonly revision: string;
  readonly browser: ClientErrorBrowser;
  readonly message?: string;
  readonly stack?: string;
}
