import {
  CLIENT_ERROR_MAX_FRAMES,
  CLIENT_ERROR_MAX_MESSAGE,
  CLIENT_ERROR_MAX_REVISION,
  CLIENT_ERROR_MAX_STACK,
  CLIENT_ERROR_PATH,
  type ClientErrorApp,
  type ClientErrorBrowser,
  type ClientErrorKind,
  type ClientErrorReport
} from '@av/contracts/client-error';

const MAX_REPORTS_PER_VIEW = 3;
const PRODUCTION_SAMPLE_RATE = 0.25;
const OWN_ASSET_PATH = /^\/(?:v2\/)?assets\/([A-Za-z0-9._-]+)$/;
const STACK_ASSET_FRAME = /(?:https?:\/\/([^/\s)'"]+))?\/(?:v2\/)?assets\/([A-Za-z0-9._-]+\.(?:m?js|ts|tsx))(?::(\d+)(?::(\d+))?)?/i;
const HTTP_URL = /https?:\/\/[^\s)'"<>]+/gi;
const OTHER_URL = /\b(?:blob|file|data|chrome-extension|moz-extension|safari-web-extension|webkit-masked-url):[^\s)'"<>]*/gi;
const COORD_PAIR = /-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}/g;
const CHUNK_ERROR = /dynamically imported module|importing a module script failed|loading (?:css )?chunk|failed to load module script/i;

interface ClientErrorReporterOptions {
  readonly app: ClientErrorApp;
  readonly apiBaseUrl: string;
  readonly revision?: string;
  readonly sampleRate?: number;
  readonly random?: () => number;
  readonly target?: Window;
  readonly doc?: Document;
  readonly userAgent?: string;
  readonly sendBeacon?: (url: string, data: BodyInit) => boolean;
  readonly fetchImpl?: typeof fetch;
}

interface ClientErrorReporter {
  report(kind: ClientErrorKind, error?: unknown): boolean;
  dispose(): void;
}

/** @internal Private launch links carry coordinates in `/launches/@lat,lon`; never report from them. */
export function isPrivateLaunchPath(pathname: string): boolean {
  let decoded = pathname;
  try { decoded = decodeURIComponent(pathname); } catch { /* keep raw */ }
  return /^\/launches\/@/.test(decoded);
}

/** @internal Coarse browser family for error grouping. */
export function detectBrowser(ua = typeof navigator === 'object' ? navigator.userAgent : ''): ClientErrorBrowser {
  if (/Edg(?:A|iOS)?\//i.test(ua)) return 'edge';
  if (/Firefox\/|FxiOS\//i.test(ua)) return 'firefox';
  if (/Chrome\/|CriOS\//i.test(ua)) return 'chrome';
  if (/Safari\//i.test(ua)) return 'safari';
  return 'other';
}

/** Whether `error` looks like a failed dynamic import / chunk load. */
export function isChunkError(error: unknown): boolean {
  const message = error instanceof Error ? error.message : typeof error === 'string' ? error : '';
  return CHUNK_ERROR.test(message);
}

function readRevision(doc?: Document): string {
  const content = doc?.querySelector<HTMLMetaElement>('meta[name="build-deployment"]')?.content ?? '';
  const cleaned = content.replace(/^%.*/, '').replace(/[^A-Za-z0-9._-]/g, '').slice(0, CLIENT_ERROR_MAX_REVISION);
  return cleaned || 'dev';
}

function sanitizeHttpUrl(raw: string, ownHost: string | null): string {
  const trailing = /[.,;]+$/.exec(raw)?.[0] ?? '';
  const core = trailing ? raw.slice(0, -trailing.length) : raw;
  try {
    const parsed = new URL(core);
    const lineCol = /:\d+(?::\d+)?$/.exec(parsed.pathname)?.[0] ?? '';
    const pathname = lineCol ? parsed.pathname.slice(0, -lineCol.length) : parsed.pathname;
    const asset = OWN_ASSET_PATH.exec(pathname);
    if (asset && (!ownHost || parsed.host === ownHost)) {
      return `${parsed.host}/assets/${asset[1]}${lineCol}${trailing}`;
    }
    return `${parsed.host}${trailing}`;
  } catch {
    return `[url]${trailing}`;
  }
}

/**
 * @internal Strips coordinates, page paths, query strings and hashes from error text.
 * URLs are cut to their host, plus `/assets/<file>` for our own bundle files.
 */
export function sanitizeErrorMessage(raw: string, ownOrigin?: string): string {
  let ownHost: string | null = null;
  if (ownOrigin) {
    try { ownHost = new URL(ownOrigin).host; } catch { /* ignore */ }
  }
  const cleaned = raw
    .replace(HTTP_URL, match => sanitizeHttpUrl(match, ownHost))
    .replace(OTHER_URL, match => `${match.slice(0, match.indexOf(':') + 1)}`)
    .replace(/\/launches\/@[^\s)'"<>]*/gi, '/launches/@')
    .replace(/\?[^\s)'"<>]*/g, '')
    .replace(/#[^\s)'"<>]*/g, '')
    .replace(COORD_PAIR, '[coord]')
    .replace(/\s+/g, ' ')
    .trim();
  return cleaned.slice(0, CLIENT_ERROR_MAX_MESSAGE);
}

/** @internal Keeps only stack frames pointing to our own `/assets/` files, stripped to host/file:line:col. */
export function sanitizeErrorStack(stack: string | undefined, ownOrigin?: string): string | undefined {
  if (!stack) return undefined;
  let ownHost: string | null = null;
  if (ownOrigin) {
    try { ownHost = new URL(ownOrigin).host; } catch { /* ignore */ }
  }
  const frames: string[] = [];
  for (const line of stack.split('\n')) {
    const match = STACK_ASSET_FRAME.exec(line);
    if (!match) continue;
    const [, host, file, ln, col] = match;
    if (host && ownHost && host !== ownHost) continue;
    const prefix = host ? `${host}/assets/` : '/assets/';
    const pos = ln ? `:${ln}${col ? `:${col}` : ''}` : '';
    frames.push(`${prefix}${file}${pos}`);
    if (frames.length >= CLIENT_ERROR_MAX_FRAMES) break;
  }
  if (!frames.length) return undefined;
  return frames.join('\n').slice(0, CLIENT_ERROR_MAX_STACK);
}

function extractErrorDetails(error: unknown, ownOrigin?: string): { message?: string; stack?: string } {
  if (error === undefined || error === null) return {};
  const rawMessage = error instanceof Error
    ? (error.name && error.name !== 'Error' ? `${error.name}: ${error.message}` : error.message || error.name)
    : typeof error === 'string'
      ? error
      : typeof error === 'object' && 'message' in error && typeof (error as { message: unknown }).message === 'string'
        ? (error as { message: string }).message
        : String(error);
  const message = sanitizeErrorMessage(rawMessage, ownOrigin);
  const rawStack = error instanceof Error ? error.stack : undefined;
  const stack = sanitizeErrorStack(rawStack, ownOrigin);
  return { ...(message ? { message } : {}), ...(stack ? { stack } : {}) };
}

function defaultSampleRate(target: Window | undefined): number {
  const host = target?.location?.hostname ?? '';
  return host === 'localhost' || host === '127.0.0.1' ? 1 : PRODUCTION_SAMPLE_RATE;
}

/**
 * Installs listeners for the first uncaught error, failed chunks, and lost WebGL contexts.
 * Samples once per page view, caps reports per page view, and skips private launch pages.
 */
export function installClientErrorReporter(options: ClientErrorReporterOptions): ClientErrorReporter {
  const target = options.target ?? (typeof window === 'object' ? window : undefined);
  const doc = options.doc ?? (typeof document === 'object' ? document : undefined);
  const noop: ClientErrorReporter = { report: () => false, dispose: () => {} };
  if (!target || !options.apiBaseUrl) return noop;
  if (isPrivateLaunchPath(target.location?.pathname ?? '')) return noop;

  const rate = options.sampleRate ?? defaultSampleRate(target);
  const rand = options.random ?? Math.random;
  if (rate <= 0 || (rate < 1 && rand() >= rate)) return noop;

  const endpoint = `${options.apiBaseUrl.replace(/\/+$/, '')}${CLIENT_ERROR_PATH}`;
  const revision = (options.revision ?? readRevision(doc)).slice(0, CLIENT_ERROR_MAX_REVISION) || 'dev';
  const browser = detectBrowser(options.userAgent);
  const ownOrigin = target.location?.origin;
  const seenKinds = new Set<ClientErrorKind>();
  let sentCount = 0;

  const send = (payload: ClientErrorReport): boolean => {
    if (isPrivateLaunchPath(target.location?.pathname ?? '')) return false;
    const body = JSON.stringify(payload);
    try {
      if (options.sendBeacon) {
        return options.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' }));
      }
      if (!options.fetchImpl && typeof navigator === 'object' && typeof navigator.sendBeacon === 'function') {
        if (navigator.sendBeacon(endpoint, new Blob([body], { type: 'text/plain' }))) return true;
      }
      const fetchImpl = options.fetchImpl ?? globalThis.fetch;
      void fetchImpl?.(endpoint, {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body,
        keepalive: true,
        credentials: 'omit',
        cache: 'no-store'
      })?.catch(() => undefined);
      return true;
    } catch {
      return false;
    }
  };

  const report = (kind: ClientErrorKind, error?: unknown): boolean => {
    if (sentCount >= MAX_REPORTS_PER_VIEW || seenKinds.has(kind)) return false;
    if (isPrivateLaunchPath(target.location?.pathname ?? '')) return false;
    seenKinds.add(kind);
    sentCount++;
    const details = kind === 'webgl' ? {} : extractErrorDetails(error, ownOrigin);
    const payload: ClientErrorReport = {
      kind,
      app: options.app,
      revision,
      browser,
      ...details
    };
    return send(payload);
  };

  const onError = (event: ErrorEvent) => {
    const err = event.error ?? (event.message ? new Error(event.message) : undefined);
    const kind: ClientErrorKind = isChunkError(err) ? 'chunk' : 'error';
    if (err instanceof Error && !err.stack && event.filename) {
      const synthetic = `${event.filename}:${event.lineno || 0}:${event.colno || 0}`;
      const details = extractErrorDetails(err, ownOrigin);
      const stack = sanitizeErrorStack(synthetic, ownOrigin);
      if (sentCount >= MAX_REPORTS_PER_VIEW || seenKinds.has(kind) || isPrivateLaunchPath(target.location?.pathname ?? '')) return;
      seenKinds.add(kind);
      sentCount++;
      send({ kind, app: options.app, revision, browser, ...details, ...(stack ? { stack } : {}) });
      return;
    }
    report(kind, err);
  };

  const onRejection = (event: PromiseRejectionEvent) => {
    const reason = event.reason;
    report(isChunkError(reason) ? 'chunk' : 'error', reason);
  };

  const onWebglLost = () => {
    report('webgl');
  };

  target.addEventListener('error', onError);
  target.addEventListener('unhandledrejection', onRejection);
  target.addEventListener('webglcontextlost', onWebglLost, true);

  return {
    report,
    dispose() {
      target.removeEventListener('error', onError);
      target.removeEventListener('unhandledrejection', onRejection);
      target.removeEventListener('webglcontextlost', onWebglLost, true);
    }
  };
}
