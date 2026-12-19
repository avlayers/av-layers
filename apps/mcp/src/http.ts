export const MAX_BODY_BYTES = 65_536;

/** Keyless and read-only, so any page may call it. */
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'mcp-session-id, mcp-protocol-version, retry-after'
};
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...CORS, ...headers } });
const rpcError = (status: number, message: string, headers: Record<string, string> = {}, code = -32000) =>
  json({ jsonrpc: '2.0', id: null, error: { code, message } }, status, headers);

/** Reads at most `limit` bytes of `body`; null past it. */
async function readCapped(body: ReadableStream<Uint8Array> | null, limit: number): Promise<string | null> {
  if (!body) return '';
  const reader = body.getReader(), chunks: Uint8Array[] = [];
  let size = 0;
  for (let chunk = await reader.read(); !chunk.done; chunk = await reader.read()) {
    size += chunk.value.byteLength;
    if (size > limit) { await reader.cancel(); return null; }
    chunks.push(chunk.value);
  }
  const bytes = new Uint8Array(size);
  chunks.reduce((offset, part) => { bytes.set(part, offset); return offset + part.byteLength; }, 0);
  return new TextDecoder().decode(bytes);
}

/**
 * Lets one JSON-RPC message through per POST, within the caller's rate limit and the body cap, and names who is calling:
 * the address the API sees, the key the limits count by, and the parsed body for the SDK.
 */
export async function admit(request: Request, limiter: Pick<RateLimit, 'limit'>): Promise<{ ip: string; caller: string; body?: unknown } | Response> {
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip) return rpcError(400, 'No caller address');
  const caller = callerKey(ip);
  if (request.method !== 'POST') return { ip, caller };
  if (!(await limiter.limit({ key: caller })).success) return rpcError(429, 'Too many requests. Try again in a minute', { 'retry-after': '60' });
  // The SDK answers other content types with 415, reading no more than its own body cap.
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return { ip, caller };
  const text = await readCapped(request.body, MAX_BODY_BYTES);
  if (text === null) return rpcError(413, 'Request too large');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return rpcError(400, 'Parse error: send one JSON-RPC message', {}, -32700); }
  // One message per POST, so the rate limit and the spend gate see every call.
  if (Array.isArray(body)) return rpcError(400, 'Batches are not supported: send one JSON-RPC message per request');
  return { ip, caller, body };
}

/** The key a caller is limited and charged by: an IPv4 address, or an IPv6 address's /64 (one subscriber's block). */
export function callerKey(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.split('::'), left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(':')}::/64`;
}
