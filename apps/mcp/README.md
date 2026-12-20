# `@av/mcp`

Cloudflare Worker serving the forecast to AI assistants over the
[Model Context Protocol](https://modelcontextprotocol.io). In Claude or
ChatGPT (developer mode), add a custom connector with the URL
`https://mcp.windmark.app/mcp` and no authentication. Claude Code:
`claude mcp add --transport http av-layers https://mcp.windmark.app/mcp`.
Clients set up by file, such as Cursor, take
`{"mcpServers":{"av-layers":{"type":"http","url":"https://mcp.windmark.app/mcp"}}}`.

```sh
pnpm test apps/mcp
pnpm --filter @av/mcp build      # bundle cap: docs/serving-budgets.md
curl -s https://mcp.windmark.app/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"point","arguments":{"lat":46.5,"lon":10,"days":1,"detail":"day"}}}'
```

A 2025-era request must accept both `application/json` and
`text/event-stream` (else 406), and its answer, `initialize` and JSON-RPC
errors included, comes as one `data: {...}` server-sent event. 2026-07-28
requests and HTTP-level rejections answer as plain JSON; a hand-written client
is simplest on the 2025 framing above, since 2026-07-28 also needs the
`Mcp-Method`/`Mcp-Name` headers and a `_meta` envelope on every request.

## Tools

[server.ts](src/server.ts) registers the tools; [forecast.ts](src/forecast.ts)
builds their answers from [`@av/client`](../../packages/client/README.md), the
same code the app runs. Every tool is read-only.

| Tool | Answers |
|---|---|
| `catalog` | Models, coverage, run times and horizons; which model Auto uses at a place; the glossary of every field and verdict |
| `point` | 1-7 local days at a place: day stars and summary, each daytime hour's verdict, hazards, wind, gust, top of lift, cloudbase, climb, rain, app link for mapped hours |
| `column` | The sounding at a place and hour |

Each day names its run, and `runs` holds each run's model, data age, next cycle
and model ground height. Auto picks per day as the app does at 18:00, then
13:00. Days past every hourly map are 3-hourly outlook days, whose hours read
`unknown` at best. Heights are above sea level or above model ground; terrain
reads stay in the app ([#1153](https://github.com/avlayers/av-layers/issues/1153) D4),
and place search waits for a later tool. [instructions.ts](src/instructions.ts)
tells the assistant how to read and word the answers.

Stateless: no session id, one JSON-RPC message per POST (batches get 400), and
`GET`/`DELETE` get 405. Any origin may call it (CORS). Each address (IPv6: its
/64) may make about 120 tool calls a minute per Cloudflare location (staging 30); past that a call answers a
tool error saying to wait a minute. Handshakes, listings and notifications are
not limited, since hosted assistants share addresses. A spent allowance is also
a tool error, with the app's link.

## Spend cap

A tool call reads the API over the `API` service binding and passes the
caller's `CF-Connecting-IP`, so the API's per-address rate limits apply. Each
API request is one unit, and every tool call at least one. The `Budget` Durable Object ([budget.ts](src/budget.ts))
holds a call's most units ([upstream.ts](src/upstream.ts)) before it runs and
returns the rest after, so calls at once stay inside the caps; past the month,
the UTC day or the caller's share of the day, the assistant gets a tool error
saying so ([gate.ts](src/gate.ts)). The ledger keeps counts in memory and
writes them every 10 s, without the holds of calls still running, so an
eviction or redeploy drops those holds and their calls charge only what they
spent. A hold whose call never settles returns after 5 minutes. Callers count by IPv4 address or IPv6 /64.
Hosted assistants call from their platform's addresses, so their users share one
address's day share and rate limit; an integrator with heavy use asks the owner
for a larger share. Limits and refusals are tool errors, which can also come as
plain JSON to 2025-era clients.

Units are estimated to cost at most $2 per million, until Workers analytics measure them (Worker requests and CPU on both Workers, R2
reads, the ledger calls), and the owner's $20 a month keeps about $4 for Durable
Object time and requests outside the units: up to 7,000,000 production and
1,000,000 staging units. Production starts at 4,500,000 until usage is
measured; the day cap is the configured month over 15. Requests that reach no tool (handshakes,
`tools/list`, notifications, refusals, limited calls, 404s, `GET`s and
`OPTIONS`) are billed Worker requests outside the units. `CALL_LIMITER` bounds
each caller's tool calls; only a Cloudflare WAF rate-limiting rule on both custom domains stops a flood
before it is billed.

| Var ([wrangler.json](wrangler.json)) | Meaning |
|---|---|
| `AV_MCP_MONTHLY_UNITS` | Units per calendar month (UTC) |
| `AV_MCP_DAILY_UNITS` | Units per UTC day: the month over 15 |
| `AV_MCP_IP_SHARE` | Largest share of a day one caller may spend |

## Deploy

The [deploy](../../docs/operations.md#deploy-the-api-and-clients) workflow
deploys this Worker after the API and Pages, passes `AV_APP_ORIGIN` and
`AV_DEPLOYMENT_ID`, and checks `/healthz`, `tools/list` and one `point` call. A
failed deploy or check rolls back to the version that was live (a first deploy
has none) and, on production deploys from main, opens an issue; the release
stays green. On a first deploy the custom domain's certificate may still be
issuing, so its check can fail; the next deploy closes that issue.
Production answers on the `mcp.windmark.app` custom domain and staging on
`mcp-staging.windmark.app`; neither has a workers.dev address, so a zone
rate-limiting rule covers every request.
