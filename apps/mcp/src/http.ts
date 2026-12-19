export const MAX_BODY_BYTES = 65_536;

/** Keyless and read-only, so any page may call it. */
export const CORS = {
  'access-control-allow-origin': '*',
  'access-control-allow-methods': 'POST, OPTIONS',
  'access-control-allow-headers': 'content-type, accept, mcp-protocol-version, mcp-session-id',
  'access-control-expose-headers': 'mcp-session-id'
};
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  Response.json(body, { status, headers: { 'cache-control': 'no-store', ...CORS, ...headers } });
const rpcError = (status: number, message: string, headers: Record<string, string> = {}) =>
  json({ jsonrpc: '2.0', id: null, error: { code: -32000, message } }, status, headers);

/**
 * Lets one JSON-RPC message through per POST, within the caller's rate limit, and names who is calling: the address the
 * API sees and the key the limits count by.
 */
export async function admit(request: Request, limiter: Pick<RateLimit, 'limit'>): Promise<{ ip: string; caller: string } | Response> {
  const ip = request.headers.get('cf-connecting-ip');
  if (!ip) return rpcError(400, 'No caller address');
  const caller = callerKey(ip);
  if (request.method !== 'POST') return { ip, caller };
  if (!(await limiter.limit({ key: caller })).success) return rpcError(429, 'Too many requests. Try again in a minute', { 'retry-after': '60' });
  if (Number(request.headers.get('content-length') ?? 0) > MAX_BODY_BYTES) return rpcError(413, 'Request too large');
  // One message per POST, so the rate limit and the spend gate see every call.
  if ((await request.clone().text()).trimStart().startsWith('[')) return rpcError(400, 'Batches are not supported: send one JSON-RPC message per request');
  return { ip, caller };
}

/** The key a caller is limited and charged by: an IPv4 address, or an IPv6 address's /64 (one subscriber's block). */
export function callerKey(ip: string): string {
  if (!ip.includes(':')) return ip;
  const [head = '', tail = ''] = ip.split('::'), left = head ? head.split(':') : [], right = tail ? tail.split(':') : [];
  const groups = ip.includes('::') ? [...left, ...Array<string>(8 - left.length - right.length).fill('0'), ...right] : left;
  return `${groups.slice(0, 4).map(group => (parseInt(group, 16) || 0).toString(16)).join(':')}::/64`;
}
