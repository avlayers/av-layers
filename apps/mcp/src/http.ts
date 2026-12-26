export const MAX_BODY_BYTES = 65_536;

/** Keyless and read-only, so any page may call it. */
export const CORS = {
  'access-control-allow-origin': '*',
  // Browser clients may send GET (stream) and DELETE (session end); the SDK answers both 405, which they must be able to read.
  'access-control-allow-methods': 'GET, POST, DELETE, OPTIONS',
  'access-control-allow-headers': '*',
  'access-control-expose-headers': 'mcp-protocol-version'
};
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...CORS, ...headers } });
export const rpcError = (status: number, message: string, headers: Record<string, string> = {}, code = -32000, id: unknown = null) =>
  json({ jsonrpc: '2.0', id, error: { code, message } }, status, headers);
// Hosted assistants call from shared addresses, so the words don't blame the person.
const LIMITED = 'The forecast tools are busy for callers from this network. Try again in a minute';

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
 * Lets one JSON-RPC message through per POST, tool calls within the caller's rate limit, all within the body cap, and
 * names who is calling: the address the API sees, the key the limits count by, and the parsed body for the SDK.
 */
export async function admit(request: Request, limiter: Pick<RateLimit, 'limit'>): Promise<{ ip: string; caller: string; body?: unknown } | Response> {
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip) return rpcError(400, 'No caller address');
  const caller = callerKey(ip);
  // The SDK answers other methods with 405 and other content types with 415, reading no more than its own body cap.
  if (request.method !== 'POST' || request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') return { ip, caller };
  const text = await readCapped(request.body, MAX_BODY_BYTES);
  if (text === null) return rpcError(413, 'Request too large');
  let body: unknown;
  try { body = JSON.parse(text); } catch { return rpcError(400, 'Parse error: send one JSON-RPC message', {}, -32700); }
  // One message per POST, so the rate limit and the spend gate see every call.
  if (Array.isArray(body)) return rpcError(400, 'Batches are not supported: send one JSON-RPC message per request', {}, -32600);
  const message = (body ?? {}) as { id?: unknown; method?: unknown };
  // Only tool calls spend: handshakes, listings and notifications pass, since hosted assistants share addresses and a
  // refused handshake reads as a broken connector. Flood protection belongs at the zone.
  if (message.method !== 'tools/call' || message.id === undefined) return { ip, caller, body };
  // A limiter fault lets the call through: the spend cap still holds.
  const { success } = await limiter.limit({ key: caller }).catch((error: unknown) => { console.error('MCP rate limiter failed', String(error)); return { success: true }; });
  // A limited tool call is a tool error the assistant can read out, not a broken connection.
  if (!success) return json({ jsonrpc: '2.0', id: message.id, result: { resultType: 'complete', content: [{ type: 'text', text: LIMITED }], isError: true } });
  return { ip, caller, body };
}

/** The key a caller is limited and charged by: an IPv4 address, or an IPv6 address's /64 (one subscriber's block). */
export function callerKey(ip: string): string {
  // IPv4, or IPv4 mapped into IPv6 (::ffff:203.0.113.7).
  if (ip.includes('.')) return ip.slice(ip.lastIndexOf(':') + 1);
  const [head = '', tail = ''] = ip.split('::'), left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(Math.max(0, 8 - left.length - right.length)).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(':')}::/64`;
}
