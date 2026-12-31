import { createMcpHandler } from '@modelcontextprotocol/server';
import { describe, expect, it, vi } from 'vitest';
import { Ledger } from '../src/budget.ts';
import { LedgerUnavailableError, spendGate } from '../src/gate.ts';
import { admit, callerKey, CORS } from '../src/http.ts';
import { createServer } from '../src/server.ts';
import { ROUTE_UNITS, SEARCH_UNITS, upstreamClient } from '../src/upstream.ts';
import { memory } from './memory-storage.ts';

const at = Date.parse('2026-12-18T10:00:00Z');
const caps = { month: 10_000, day: 1_000, ipShare: 0.5 };

function setup(now = () => at, limits = caps) {
  const ledger = new Ledger(memory()), pending: Promise<unknown>[] = [], refused = new Map();
  const calls = { reserve: vi.spyOn(ledger, 'reserve'), settle: vi.spyOn(ledger, 'settle') };
  const gate = (caller: string) => spendGate({ ledger, caps: limits, caller, appOrigin: 'https://windmark.app', waitUntil: promise => pending.push(promise), now, refused });
  return { calls, gate, settled: () => Promise.all(pending) };
}

describe('spendGate', () => {
  it('charges what a call spent and at least one unit, also when it throws', async () => {
    const { calls, gate, settled } = setup();
    expect(await gate('a')(async meter => { meter.units = 3; return 'ok'; })).toEqual({ value: 'ok' });
    await expect(gate('a')(async meter => { meter.units = 2; throw new Error('boom'); })).rejects.toThrow('boom');
    expect(await gate('a')(async () => 'nothing read')).toEqual({ value: 'nothing read' });
    await settled();
    expect(calls.settle.mock.calls.map(call => call[1])).toEqual([3, 2, 1]);
  });

  it('asks the ledger again a minute after its refusal, however often it is called meanwhile', async () => {
    let now = at, release = () => {};
    const { calls, gate } = setup(() => now), running = new Promise<void>(resolve => { release = resolve; });
    const held = [gate('a')(() => running), gate('a')(() => running)];
    expect(await gate('a')(async () => 'ok')).toHaveProperty('refused');
    now = at + 50_000;
    expect(await gate('a')(async () => 'ok')).toHaveProperty('refused');
    release();
    await Promise.all(held);
    now = at + 61_000;
    calls.reserve.mockClear();
    expect(await gate('a')(async () => 'ok')).toEqual({ value: 'ok' });
    expect(calls.reserve).toHaveBeenCalled();
  });

  it('forgets a caller refusal at 00:00 UTC, as its text says', async () => {
    let now = Date.parse('2026-12-18T23:59:30Z'), release = () => {};
    const { gate } = setup(() => now), running = new Promise<void>(resolve => { release = resolve; });
    const held = [gate('a')(() => running), gate('a')(() => running)];
    expect(await gate('a')(async () => 'ok')).toHaveProperty('refused');
    now = Date.parse('2026-12-19T00:00:01Z');
    expect(await gate('a')(async () => 'ok')).toEqual({ value: 'ok' });
    release();
    await Promise.all(held);
  });

  it('forgets a month refusal when the month turns', async () => {
    let now = Date.parse('2026-12-31T23:59:30Z'), release = () => {};
    const { calls, gate } = setup(() => now, { month: 300, day: 300, ipShare: 1 }), running = new Promise<void>(resolve => { release = resolve; });
    const held = gate('a')(() => running);
    expect(await gate('b')(async () => 'ok')).toEqual({ refused: expect.stringContaining('This month') });
    now = Date.parse('2027-01-01T00:00:01Z');
    calls.reserve.mockClear();
    expect(await gate('b')(async () => 'ok')).toEqual({ value: 'ok' });
    expect(calls.reserve).toHaveBeenCalled();
    release();
    await held;
  });

  it('reports an unreachable ledger as a transient failure, running nothing', async () => {
    const { calls, gate } = setup(), work = vi.fn(async () => 'ok');
    calls.reserve.mockRejectedValueOnce(new Error('Durable Object reset'));
    await expect(gate('a')(work)).rejects.toBeInstanceOf(LedgerUnavailableError);
    expect(work).not.toHaveBeenCalled();
  });

  it('holds units while calls run, and remembers a refusal for a minute without asking the ledger again', async () => {
    let now = at, release = () => {};
    const { calls, gate } = setup(() => now), running = new Promise<void>(resolve => { release = resolve; });
    // Two calls in flight hold 400 of the caller's 500.
    const first = gate('a')(() => running.then(() => 'ok')), second = gate('a')(() => running.then(() => 'ok'));
    const refused = await gate('a')(async () => 'ok');
    expect(refused).toEqual({ refused: expect.stringContaining('for callers from this network is used up') });
    expect(refused).toEqual({ refused: expect.stringContaining('https://windmark.app') });
    release();
    await Promise.all([first, second]);
    calls.reserve.mockClear();
    expect(await gate('a')(async () => 'ok')).toHaveProperty('refused');
    expect(calls.reserve).not.toHaveBeenCalled();
    expect(await gate('b')(async () => 'ok')).toEqual({ value: 'ok' });
    now = at + 60_001;
    expect(await gate('a')(async () => 'ok')).toEqual({ value: 'ok' });
  });

  it('logs each ledger refusal with its kind and tool, omits caller addresses, and skips remembered refusals', async () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      let release = () => {};
      const { calls, gate, settled } = setup(), running = new Promise<void>(resolve => { release = resolve; });
      const first = gate('203.0.113.7')(() => running.then(() => 'ok'), undefined, 'point');
      const second = gate('203.0.113.7')(() => running.then(() => 'ok'), undefined, 'point');
      expect(await gate('203.0.113.7')(async () => 'ok', undefined, 'find')).toHaveProperty('refused');
      // Remembered refusal does not ask the ledger or log again.
      expect(await gate('203.0.113.7')(async () => 'ok', undefined, 'find')).toHaveProperty('refused');
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn).toHaveBeenCalledWith('MCP spend refused', { kind: 'caller', tool: 'find' });
      expect(JSON.stringify(warn.mock.calls)).not.toContain('203.0.113.7');
      calls.settle.mockRejectedValueOnce(new Error('storage busy'));
      release();
      await Promise.all([first, second]);
      await settled();
      expect(err).toHaveBeenCalledWith('MCP ledger settle failed', { units: 0, error: 'Error: storage busy' });
      expect(JSON.stringify(err.mock.calls)).not.toContain('203.0.113.7');
    } finally {
      warn.mockRestore();
      err.mockRestore();
    }
  });
});

describe('admit', () => {
  it('lets browser clients read the 405 for GET and DELETE', () => {
    expect(CORS['access-control-allow-methods'].split(', ')).toEqual(expect.arrayContaining(['GET', 'POST', 'DELETE', 'OPTIONS']));
  });

  const limiter = (success = true) => ({ limit: vi.fn(async () => ({ success })) });
  const post = (body: string, ip = '203.0.113.7', type = 'application/json; charset=utf-8') => new Request('https://mcp.test/mcp', { method: 'POST', body, headers: { 'cf-connecting-ip': ip, 'content-type': type } });

  it('counts IPv6 callers by their /64 and lets one message through', async () => {
    const gate = limiter(), call = '{"jsonrpc":"2.0","id":1,"method":"tools/call"}';
    expect(await admit(post(call, '2001:db8:1:2:aaaa::1'), gate)).toEqual({ ip: '2001:db8:1:2:aaaa::1', caller: '2001:db8:1:2::/64', body: JSON.parse(call) });
    expect(gate.limit).toHaveBeenCalledWith({ key: '2001:db8:1:2::/64' });
    expect(callerKey('2001:db8::1')).toBe('2001:db8:0:0::/64');
    expect(callerKey('203.0.113.7')).toBe('203.0.113.7');
    expect(callerKey('::ffff:203.0.113.7')).toBe('203.0.113.7');
  });

  it('limits only tool calls, so a shared address never breaks the handshake', async () => {
    for (const message of ['{"jsonrpc":"2.0","method":"notifications/initialized"}', '{"jsonrpc":"2.0","id":4,"method":"initialize"}', '{"jsonrpc":"2.0","id":5,"method":"tools/list"}']) {
      expect(await admit(post(message), limiter(false))).toMatchObject({ body: JSON.parse(message) });
    }
    const broken = { limit: vi.fn(async () => { throw new Error('limiter down'); }) };
    vi.spyOn(console, 'error').mockImplementation(() => {});
    expect(await admit(post('{"jsonrpc":"2.0","id":6,"method":"tools/call"}'), broken)).toHaveProperty('body');
    vi.restoreAllMocks();
  });

  it('passes the parsed message on, and leaves other content types to the SDK\'s 415', async () => {
    expect(await admit(post('{"jsonrpc":"2.0","id":1,"method":"tools/list"}'), limiter())).toMatchObject({ body: { method: 'tools/list' } });
    expect(await admit(post('{}', '203.0.113.7', 'text/plain'), limiter())).toEqual({ ip: '203.0.113.7', caller: '203.0.113.7' });
    const broken = (await admit(post('{'), limiter())) as Response;
    expect([broken.status, (await broken.json() as { error: { code: number } }).error.code]).toEqual([400, -32700]);
  });

  it('refuses batches, bodies past the cap and unknown callers', async () => {
    const batch = (await admit(post('\uFEFF \n[{"jsonrpc":"2.0"}]'), limiter())) as Response;
    expect([batch.status, (await batch.json() as { error: { message: string } }).error.message]).toEqual([400, expect.stringContaining('Batches')]);
    const chunked = new ReadableStream({ start(controller) { for (let i = 0; i < 70; i++) controller.enqueue(new Uint8Array(1024).fill(32)); controller.close(); } });
    const large = new Request('https://mcp.test/mcp', { method: 'POST', body: chunked, headers: { 'cf-connecting-ip': '203.0.113.7', 'content-type': 'application/json' }, duplex: 'half' } as RequestInit);
    expect(((await admit(large, limiter())) as Response).status).toBe(413);
    expect(((await admit(new Request('https://mcp.test/mcp', { method: 'POST', body: '{}' }), limiter())) as Response).status).toBe(400);
  });

  it('answers a limited tool call as a tool error the assistant can read', async () => {
    const limited = (await admit(post('{"jsonrpc":"2.0","id":9,"method":"tools/call","params":{"name":"point"}}'), limiter(false))) as Response;
    expect([limited.status, limited.headers.get('access-control-allow-origin')]).toEqual([200, '*']);
    expect(await limited.json()).toMatchObject({ id: 9, result: { resultType: 'complete', isError: true, content: [{ text: expect.stringContaining('Try again in a minute') }] } });
  });
});

describe('upstreamClient', () => {
  it('weights the solver and packs, tracking HTTP attempts independently', async () => {
    const api = { fetch: vi.fn(async () => Response.json({})) } as unknown as Fetcher;
    const meter = { units: 0, closed: false, attempts: 0, held: SEARCH_UNITS };
    const get = upstreamClient(api, '203.0.113.7', meter).xcOptions.fetchImpl!;
    for (const path of ['route-estimate', 'route-pack', 'latest']) await get('https://api.internal/' + path + '?x=1');
    expect(meter).toMatchObject({ units: 299, attempts: 3 });
    await expect(get('https://api.internal/route-estimate')).rejects.toThrow();
    meter.attempts = 200;
    await expect(get('https://api.internal/latest')).rejects.toThrow();
    expect(api.fetch).toHaveBeenCalledTimes(3);
  });

  it('settles a task search by x-av-r2-reads and keeps the reservation without it', async () => {
    let release!: () => void;
    const inflight = new Promise<void>(resolve => { release = resolve; });
    const responses = [
      new Response('{}', { headers: { 'x-av-r2-reads': '21' } }),
      new Response('busy', { status: 503, headers: { 'x-av-r2-reads': '0' } }),
      new Response('{}', { headers: { 'x-av-r2-reads': '768' } }),
      new Response('{}')
    ];
    const api = { fetch: vi.fn(async () => {
      const next = responses.shift()!;
      if (responses.length === 3) await inflight;
      return next;
    }) } as unknown as Fetcher;
    const meter = { units: 0, closed: false, attempts: 0, held: ROUTE_UNITS };
    const get = upstreamClient(api, '203.0.113.7', meter).xcOptions.fetchImpl!;
    const pending = get('https://api.internal/route-estimate?mode=auto');
    expect(meter.units).toBe(290);
    release();
    await pending;
    expect(meter.units).toBeLessThan(30);
    expect(meter.units).toBe(25);
    await get('https://api.internal/route-estimate?mode=auto');
    expect(meter.units).toBe(29);
    await get('https://api.internal/route-estimate?mode=auto');
    expect(meter.units).toBe(319);
    await get('https://api.internal/route-estimate?mode=auto');
    expect(meter.units).toBe(609);
  });

  it('leaves room for a cheap call when a large reservation fails', async () => {
    const { gate } = setup();
    expect(await gate('a')(async () => 'heavy', ROUTE_UNITS)).toHaveProperty('refused');
    expect(await gate('a')(async () => 'ok')).toEqual({ value: 'ok' });
  });

  it('reserves search units for suggest and route units for route and timed reach', async () => {
    const held: (number | undefined)[] = [];
    const handler = createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: () => at, gate: async (_work, units) => { held.push(units); return { refused: 'stop' }; } }),
      { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0, logger: { warn: () => {}, debug: () => {} } });
    const call = (name: string, args: object) => handler.fetch(new Request('https://mcp.test/mcp', {
      method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name, arguments: args } })
    }));
    await call('suggest', { lat: 46.4, lon: 8.1 });
    await call('route', { points: [{ lat: 46.4, lon: 8.1 }, { lat: 46.6, lon: 8.2 }] });
    await call('reach', { lat: 46.4, lon: 8.1, start: '2026-12-18T11:00Z', speed_kmh: 25, speed_basis: 'still_air' });
    await call('reach', { lat: 46.4, lon: 8.1 });
    expect(held).toEqual([SEARCH_UNITS, ROUTE_UNITS, ROUTE_UNITS, undefined]);
  });

  it('logs the tool name on failure without any caller address', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => {});
    try {
      const handler = createMcpHandler(() => createServer({ appOrigin: 'https://windmark.app', now: () => at, gate: async () => { throw new Error('upstream down'); } }),
        { responseMode: 'json', maxSubscriptions: 0, keepAliveMs: 0, logger: { warn: () => {}, debug: () => {} } });
      const response = await handler.fetch(new Request('https://mcp.test/mcp', {
        method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
        body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call', params: { name: 'point', arguments: { lat: 46.4, lon: 8.1 } } })
      }));
      const body = await response.text();
      const payload = JSON.parse(/^data: (.*)$/m.exec(body)?.[1] ?? body);
      expect(payload).toMatchObject({ result: { isError: true } });
      expect(err).toHaveBeenCalledWith('MCP tool failed', { tool: 'point', error: 'Error: upstream down' });
    } finally {
      err.mockRestore();
    }
  });

  it('retries a lost binding once as the caller, counting both requests', async () => {
    const seen: (string | null)[] = [];
    let attempts = 0;
    const api = { fetch: async (request: Request) => {
      seen.push(`${new URL(request.url).origin} ${request.headers.get('cf-connecting-ip')}`);
      if (attempts++ === 0) throw new Error('internal error; reference = abc');
      return Response.json({ models: [] });
    } } as unknown as Fetcher;
    const meter = { units: 0, closed: false };
    vi.useFakeTimers();
    try {
      const result = upstreamClient(api, '203.0.113.7', meter, 'https://api.example').catalog();
      await vi.runAllTimersAsync();
      expect(await result).toEqual([]);
    } finally { vi.useRealTimers(); }
    expect([seen, meter.units]).toEqual([['https://api.example 203.0.113.7', 'https://api.example 203.0.113.7'], 2]);
  });

  it('makes no request once the call is settled or past its limit', async () => {
    const api = { fetch: vi.fn(async () => Response.json({ models: [] })) } as unknown as Fetcher;
    await expect(upstreamClient(api, '203.0.113.7', { units: 0, closed: true }).catalog()).rejects.toThrow('at most 200');
    await expect(upstreamClient(api, '203.0.113.7', { units: 200, closed: false }).catalog()).rejects.toThrow('at most 200');
    expect(api.fetch).not.toHaveBeenCalled();
  });
});
