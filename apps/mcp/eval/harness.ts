import { fileURLToPath } from 'node:url';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { createServer } from '../src/server.ts';
import { INSTRUCTIONS } from '../src/instructions.ts';
import { LaunchClient, MAX_UPSTREAM_REQUESTS, UpstreamLimitError } from '../src/upstream.ts';
import { freezeFetch, serveSiteFiles, type Freeze, type Mode, type Reads } from './freeze.ts';

/** A tool as the assistant sees it: tools/list's name, description and input schema. */
interface ListedTool { readonly name: string; readonly description: string; readonly inputSchema: Record<string, unknown> }
/** One tool call: the text content a client passes to the model, and what it cost. */
export interface Call { readonly name: string; readonly args: unknown; readonly text: string; readonly isError: boolean; readonly reads: number; readonly offCassette: readonly string[]; readonly bytes: number; readonly ms: number }

const PUBLIC = fileURLToPath(new URL('../../preview/public', import.meta.url));
let id = 0;

/** The real MCP server over JSON-RPC, reading the freeze; one server and client per call, as the Worker does per request. */
export function harness(freeze: Freeze, mode: Mode) {
  serveSiteFiles(freeze.meta.app_origin, PUBLIC);
  const rpc = async (method: string, params: object, reads: Reads) => {
    const handler = createMcpHandler(() => createServer({
      appOrigin: freeze.meta.app_origin,
      now: () => freeze.now,
      gate: async (work, units = MAX_UPSTREAM_REQUESTS) => {
        const fetchImpl = freezeFetch(freeze, mode, reads);
        const metered: typeof fetch = (input, init) => reads.count >= units ? Promise.reject(new UpstreamLimitError(units)) : fetchImpl(input, init);
        const meter = { get units() { return reads.count; }, closed: false, limit: units };
        return { value: await work(new LaunchClient({ baseUrl: freeze.meta.api_origin, now: () => freeze.now, fetchImpl: metered }), meter) };
      }
    }), { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0, logger: { warn: () => {}, debug: () => {} } });
    const response = await handler.fetch(new Request('https://mcp.eval/mcp', { method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: ++id, method, params }) }));
    const text = await response.text(), body = JSON.parse(response.headers.get('content-type')?.includes('text/event-stream') ? /^data: (.*)$/m.exec(text)![1]! : text) as { result?: unknown; error?: { message: string } };
    if (body.error) return { content: [{ type: 'text', text: body.error.message }], isError: true };
    return body.result;
  };
  return {
    instructions: INSTRUCTIONS,
    async tools(): Promise<ListedTool[]> {
      return ((await rpc('tools/list', {}, { count: 0, offCassette: [] })) as { tools: ListedTool[] }).tools;
    },
    async call(name: string, args: unknown): Promise<Call> {
      const reads: Reads = { count: 0, offCassette: [] }, started = performance.now();
      const result = await rpc('tools/call', { name, arguments: args }, reads) as { content?: { type: string; text?: string }[]; isError?: boolean };
      const text = (result.content ?? []).filter(part => part.type === 'text').map(part => part.text).join('\n');
      return { name, args, text, isError: !!result.isError, reads: reads.count, offCassette: reads.offCassette, bytes: Buffer.byteLength(text), ms: Math.round(performance.now() - started) };
    }
  };
}
export type Harness = ReturnType<typeof harness>;
