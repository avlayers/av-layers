import { CLIENT_ERROR_MAX_BYTES } from '@av/contracts/client-error';
import { query } from './http';
import { fail } from './problem';
import { clientErrorSchema } from './routes';

async function readBoundedText(request: Request, maxBytes: number): Promise<string> {
  const declared = request.headers.get('content-length');
  if (declared !== null) {
    const length = Number(declared);
    if (!Number.isFinite(length) || length < 0) fail(400, 'invalid-body', 'Invalid content length');
    if (length > maxBytes) fail(413, 'payload-too-large', 'Client error report exceeds byte limit');
  }
  const stream = request.body;
  if (!stream) fail(400, 'invalid-body', 'Missing request body');
  const reader = stream.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!value) continue;
      total += value.byteLength;
      if (total > maxBytes) {
        void reader.cancel().catch(() => {});
        fail(413, 'payload-too-large', 'Client error report exceeds byte limit');
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const body = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    body.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return new TextDecoder().decode(body);
}

/** Validates a browser error report and records one Analytics Engine data point. */
export async function handleClientError(request: Request, dataset?: AnalyticsEngineDataset): Promise<Response> {
  query(new URL(request.url), []);
  const text = await readBoundedText(request, CLIENT_ERROR_MAX_BYTES);
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    fail(400, 'invalid-body', 'Invalid client error report');
  }
  const result = clientErrorSchema.safeParse(parsed);
  if (!result.success) fail(400, 'invalid-body', 'Invalid client error report');
  const report = result.data;
  dataset?.writeDataPoint({
    indexes: [`${report.app}:${report.revision}`],
    blobs: [report.kind, report.app, report.revision, report.browser, report.message ?? '', report.stack ?? ''],
    doubles: [1]
  });
  return new Response(null, { status: 204, headers: { 'cache-control': 'no-store' } });
}
