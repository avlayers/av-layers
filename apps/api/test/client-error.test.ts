import { describe, expect, it, vi } from 'vitest';
import { CLIENT_ERROR_MAX_BYTES, CLIENT_ERROR_PATH } from '@av/contracts/client-error';
import { createApp } from '../src/index';
import { fetchApi, limiter, workerEnv } from './api-env';

const app = createApp();

describe('POST /v1/events/client-error', () => {
  it('writes one Analytics Engine data point for a valid report and returns 204', async () => {
    const writeDataPoint = vi.fn();
    const clientErrors = limiter(true);
    const env = workerEnv({}, {
      CLIENT_ERROR_RATE_LIMITER: clientErrors,
      CLIENT_ERRORS: { writeDataPoint } as unknown as AnalyticsEngineDataset
    });

    const response = await fetchApi(app, CLIENT_ERROR_PATH, env, {
      init: {
        method: 'POST',
        headers: { 'content-type': 'text/plain' },
        body: JSON.stringify({
          kind: 'error',
          app: 'preview',
          revision: 'abc1234',
          browser: 'safari',
          message: 'TypeError: boom',
          stack: 'www.windmark.app/assets/m-123.js:12:4'
        })
      }
    });

    expect(response.status).toBe(204);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(clientErrors.limit).toHaveBeenCalledTimes(1);
    expect(writeDataPoint).toHaveBeenCalledWith({
      indexes: ['preview:abc1234'],
      blobs: ['error', 'preview', 'abc1234', 'safari', 'TypeError: boom', 'www.windmark.app/assets/m-123.js:12:4'],
      doubles: [1]
    });
  });

  it('enforces its own rate limit and returns 429 before parsing body', async () => {
    const writeDataPoint = vi.fn();
    const env = workerEnv({}, {
      CLIENT_ERROR_RATE_LIMITER: limiter(false),
      CLIENT_ERRORS: { writeDataPoint } as unknown as AnalyticsEngineDataset
    });

    const response = await fetchApi(app, CLIENT_ERROR_PATH, env, {
      init: { method: 'POST', body: 'not-json' }
    });

    expect(response.status).toBe(429);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('rejects oversized bodies with 413', async () => {
    const writeDataPoint = vi.fn();
    const env = workerEnv({}, {
      CLIENT_ERROR_RATE_LIMITER: limiter(true),
      CLIENT_ERRORS: { writeDataPoint } as unknown as AnalyticsEngineDataset
    });

    const response = await fetchApi(app, CLIENT_ERROR_PATH, env, {
      init: {
        method: 'POST',
        body: JSON.stringify({ kind: 'error', app: 'preview', revision: 'abc', browser: 'chrome', message: 'a'.repeat(CLIENT_ERROR_MAX_BYTES) })
      }
    });

    expect(response.status).toBe(413);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('rejects oversized streamed bodies without Content-Length with 413', async () => {
    const writeDataPoint = vi.fn();
    const env = workerEnv({}, {
      CLIENT_ERROR_RATE_LIMITER: limiter(true),
      CLIENT_ERRORS: { writeDataPoint } as unknown as AnalyticsEngineDataset
    });
    const chunk = new TextEncoder().encode('a'.repeat(1024));
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.enqueue(chunk);
        controller.close();
      }
    });

    const response = await fetchApi(app, CLIENT_ERROR_PATH, env, {
      init: { method: 'POST', body: stream, duplex: 'half' } as RequestInit
    });

    expect(response.status).toBe(413);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('rejects unknown fields, bad schemas, and query parameters with 400', async () => {
    const writeDataPoint = vi.fn();
    const env = workerEnv({}, {
      CLIENT_ERROR_RATE_LIMITER: limiter(true),
      CLIENT_ERRORS: { writeDataPoint } as unknown as AnalyticsEngineDataset
    });

    const badPayloads = [
      'not-json',
      JSON.stringify({ kind: 'error', app: 'preview', revision: 'abc', browser: 'chrome', lat: 45.8, lon: 6.2 }),
      JSON.stringify({ kind: 'unknown', app: 'preview', revision: 'abc', browser: 'chrome' }),
      JSON.stringify({ kind: 'error', app: 'preview', revision: 'bad rev with spaces', browser: 'chrome' }),
      JSON.stringify({ kind: 'error', app: 'preview', revision: 'abc', browser: 'chrome', message: 'x'.repeat(201) })
    ];

    for (const body of badPayloads) {
      const response = await fetchApi(app, CLIENT_ERROR_PATH, env, { init: { method: 'POST', body } });
      expect(response.status).toBe(400);
    }

    const withQuery = await fetchApi(app, `${CLIENT_ERROR_PATH}?lat=45.8`, env, {
      init: { method: 'POST', body: JSON.stringify({ kind: 'webgl', app: 'web', revision: 'abc', browser: 'firefox' }) }
    });
    expect(withQuery.status).toBe(400);
    expect(writeDataPoint).not.toHaveBeenCalled();
  });

  it('answers OPTIONS with POST allowed and rejects GET with 405', async () => {
    const env = workerEnv({}, { CLIENT_ERROR_RATE_LIMITER: limiter(true) });
    const preflight = await fetchApi(app, CLIENT_ERROR_PATH, env, { init: { method: 'OPTIONS' } });
    expect(preflight.status).toBe(204);
    expect(preflight.headers.get('access-control-allow-methods')).toContain('POST');

    const getRes = await fetchApi(app, CLIENT_ERROR_PATH, env, { init: { method: 'GET' } });
    expect(getRes.status).toBe(405);
    expect(getRes.headers.get('allow')).toContain('POST');
  });
});
