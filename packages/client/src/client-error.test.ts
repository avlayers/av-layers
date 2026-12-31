// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  CLIENT_ERROR_MAX_MESSAGE,
  CLIENT_ERROR_MAX_STACK,
  CLIENT_ERROR_PATH
} from '@av/contracts/client-error';
import {
  detectBrowser,
  installClientErrorReporter,
  isPrivateLaunchPath,
  sanitizeErrorMessage,
  sanitizeErrorStack
} from './client-error';

describe('client error sanitization', () => {
  it('cuts URLs to host, keeps only own /assets/ filenames, and strips coordinates, queries and hashes', () => {
    const origin = 'https://www.windmark.app';
    expect(sanitizeErrorMessage(
      'Failed to fetch https://api.windmark.app/v1/models/gfs/runs/20261230/sample?lat=45.8142&lon=6.2040#top',
      origin
    )).toBe('Failed to fetch api.windmark.app');

    expect(sanitizeErrorMessage(
      'Tile error at https://tiles.openfreemap.org/planet/2026/10/528/360.pbf',
      origin
    )).toBe('Tile error at tiles.openfreemap.org');

    expect(sanitizeErrorMessage(
      'Error on https://www.windmark.app/launches/@45.8142,6.2040?t=2026-12-30T12:00Z',
      origin
    )).toBe('Error on www.windmark.app');

    expect(sanitizeErrorMessage(
      'Failed to load https://www.windmark.app/assets/m-Ab12_c.js?v=1',
      origin
    )).toBe('Failed to load www.windmark.app/assets/m-Ab12_c.js');

    expect(sanitizeErrorMessage(
      'Failed to load https://www.windmark.app/assets/m-Ab12_c.js:14:22?v=1',
      origin
    )).toBe('Failed to load www.windmark.app/assets/m-Ab12_c.js:14:22');

    expect(sanitizeErrorMessage(
      'Failed to load https://www.windmark.app/assets/m-Ab12_c.js:14:22',
      origin
    )).toBe('Failed to load www.windmark.app/assets/m-Ab12_c.js:14:22');

    expect(sanitizeErrorMessage(
      'Bad point at 45.8142, 6.2040 on /launches/@45.8142,6.2040?model=gfs',
      origin
    )).toBe('Bad point at [coord] on /launches/@');

    expect(sanitizeErrorMessage(
      'Encoded launch /launches/%4045.8142,6.2040?model=gfs',
      origin
    )).toBe('Encoded launch /launches/@');

    expect(sanitizeErrorMessage('x'.repeat(CLIENT_ERROR_MAX_MESSAGE + 50), origin)).toHaveLength(CLIENT_ERROR_MAX_MESSAGE);
  });

  it('keeps only stack frames from our own /assets/ files and strips third-party or extension frames', () => {
    const raw = [
      'TypeError: Cannot read properties of undefined',
      '    at render (https://www.windmark.app/assets/m-abc123.js:12:34)',
      '    at Object.run (https://evil.example/assets/evil.js:1:2)',
      '    at Object.sub (https://evil.example/sub/assets/evil.js:1:2)',
      '    at chrome-extension://abcdef/assets/content.js:9:10',
      '    at file:///Users/alice/assets/secret.js:1:2',
      '    at /assets/unqualified.js:3:4',
      '    at load (https://www.windmark.app/v2/assets/w-xyz789.js:99:4)',
      '    at https://www.windmark.app/launches/@45.8,6.2:1:1'
    ].join('\n');

    expect(sanitizeErrorStack(raw, 'https://www.windmark.app')).toBe(
      'www.windmark.app/assets/m-abc123.js:12:34\nwww.windmark.app/assets/w-xyz789.js:99:4'
    );
  });

  it('caps stack length and frame count', () => {
    const raw = Array.from({ length: 20 }, (_, i) => `at fn (https://www.windmark.app/assets/m-chunk-${i}.js:${i}:1)`).join('\n');
    const cleaned = sanitizeErrorStack(raw, 'https://www.windmark.app')!;
    expect(cleaned.split('\n').length).toBeLessThanOrEqual(8);
    expect(cleaned.length).toBeLessThanOrEqual(CLIENT_ERROR_MAX_STACK);
  });

  it('detects private launch paths including percent-encoded @', () => {
    expect(isPrivateLaunchPath('/launches/@45.8142,6.2040')).toBe(true);
    expect(isPrivateLaunchPath('/launches/%4045.8142,6.2040')).toBe(true);
    expect(isPrivateLaunchPath('/launches/col-de-la-forclaz')).toBe(false);
    expect(isPrivateLaunchPath('/launches')).toBe(false);
    expect(isPrivateLaunchPath('/')).toBe(false);
  });

  it('classifies browser families', () => {
    expect(detectBrowser('Mozilla/5.0 (Macintosh) AppleWebKit/605.1.15 Version/17.4 Safari/605.1.15')).toBe('safari');
    expect(detectBrowser('Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36')).toBe('chrome');
    expect(detectBrowser('Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36 Edg/125.0.0.0')).toBe('edge');
    expect(detectBrowser('Mozilla/5.0 Gecko/20100101 Firefox/126.0')).toBe('firefox');
    expect(detectBrowser('CustomBot/1.0')).toBe('other');
  });
});

describe('installClientErrorReporter', () => {
  afterEach(() => {
    history.replaceState(null, '', '/');
    document.head.innerHTML = '';
  });

  it('sends one sanitized report per kind and never leaks lat, lon, query, or page address', () => {
    history.replaceState(null, '', '/?lat=45.8142&lon=6.2040&site=45.8142,6.2470');
    document.head.innerHTML = '<meta name="build-deployment" content="abc1234" />';
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const reporter = installClientErrorReporter({
      app: 'preview',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 1,
      userAgent: 'Mozilla/5.0 Chrome/125.0.0.0 Safari/537.36',
      fetchImpl
    });

    const err = new TypeError('Failed at https://api.windmark.app/v1/models/gfs/runs/1/sample?lat=45.8142&lon=6.2040');
    err.stack = 'TypeError: boom\n    at draw (https://localhost:3000/assets/m-main.js:10:5)\n    at https://other.test/assets/x.js:1:1';
    window.dispatchEvent(new ErrorEvent('error', { error: err, message: err.message }));
    // Second uncaught error in the same page view is suppressed.
    window.dispatchEvent(new ErrorEvent('error', { error: new Error('second error'), message: 'second error' }));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    const [url, init] = fetchImpl.mock.calls[0]!;
    expect(url).toBe(`https://api.windmark.app${CLIENT_ERROR_PATH}`);
    expect(init?.method).toBe('POST');
    expect(init?.credentials).toBe('omit');
    const bodyText = String(init?.body);
    const parsed = JSON.parse(bodyText) as Record<string, unknown>;
    expect(Object.keys(parsed).sort()).toEqual(['app', 'browser', 'kind', 'message', 'revision', 'stack']);
    expect(parsed).toEqual({
      kind: 'error',
      app: 'preview',
      revision: 'abc1234',
      browser: 'chrome',
      message: 'TypeError: Failed at api.windmark.app',
      stack: 'localhost:3000/assets/m-main.js:10:5'
    });
    expect(bodyText).not.toContain('45.8142');
    expect(bodyText).not.toContain('6.2040');
    expect(bodyText).not.toContain('lat=');
    expect(bodyText).not.toContain('lon=');
    expect(bodyText).not.toContain('site=');

    // Captures non-bubbling webglcontextlost on a canvas.
    const canvas = document.createElement('canvas');
    document.body.append(canvas);
    canvas.dispatchEvent(new Event('webglcontextlost', { bubbles: false, cancelable: true }));
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    expect(JSON.parse(String(fetchImpl.mock.calls[1]![1]?.body))).toEqual({
      kind: 'webgl',
      app: 'preview',
      revision: 'abc1234',
      browser: 'chrome'
    });
    canvas.remove();

    // Caps total reports per page view at 3.
    expect(reporter.report('chunk', new Error('Failed to fetch dynamically imported module: https://localhost:3000/assets/m-lazy.js'))).toBe(true);
    expect(reporter.report('start', new Error('Could not start'))).toBe(false);
    expect(fetchImpl).toHaveBeenCalledTimes(3);

    reporter.dispose();
  });

  it('never runs or sends on private launch pages, including after SPA navigation', () => {
    history.replaceState(null, '', '/launches/@45.8142,6.2040');
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const blocked = installClientErrorReporter({
      app: 'launches',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 1,
      fetchImpl
    });
    expect(blocked.report('error', new Error('boom'))).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();

    // Start on public /launches, then navigate via pushState to a private launch.
    history.replaceState(null, '', '/launches');
    const active = installClientErrorReporter({
      app: 'launches',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 1,
      fetchImpl
    });
    history.pushState(null, '', '/launches/@45.8142,6.2040');
    expect(active.report('error', new Error('boom'))).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    active.dispose();
  });

  it('respects sampling rate per page view', () => {
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const dropped = installClientErrorReporter({
      app: 'web',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 0.25,
      random: () => 0.5,
      fetchImpl
    });
    expect(dropped.report('error', new Error('boom'))).toBe(false);
    expect(fetchImpl).not.toHaveBeenCalled();
    dropped.dispose();
  });

  it('uses event.filename when ErrorEvent has no error object', () => {
    document.head.innerHTML = '<meta name="build-deployment" content="rev99" />';
    const fetchImpl = vi.fn<typeof fetch>(async () => new Response(null, { status: 204 }));
    const reporter = installClientErrorReporter({
      app: 'preview',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 1,
      userAgent: 'Mozilla/5.0 Gecko/20100101 Firefox/126.0',
      fetchImpl
    });

    window.dispatchEvent(new ErrorEvent('error', {
      message: 'ReferenceError: x is not defined',
      filename: `${window.location.origin}/assets/m-entry.js`,
      lineno: 42,
      colno: 7
    }));

    expect(fetchImpl).toHaveBeenCalledTimes(1);
    expect(JSON.parse(String(fetchImpl.mock.calls[0]![1]?.body))).toEqual({
      kind: 'error',
      app: 'preview',
      revision: 'rev99',
      browser: 'firefox',
      message: 'ReferenceError: x is not defined',
      stack: `${window.location.host}/assets/m-entry.js:42:7`
    });
    reporter.dispose();
  });

  it('does not make live network requests in test DOM environments without an injected transport', () => {
    const spy = vi.spyOn(globalThis, 'fetch');
    const reporter = installClientErrorReporter({
      app: 'preview',
      apiBaseUrl: 'https://api.windmark.app',
      sampleRate: 1
    });
    expect(reporter.report('error', new Error('boom'))).toBe(false);
    expect(spy).not.toHaveBeenCalled();
    spy.mockRestore();
    reporter.dispose();
  });
});
