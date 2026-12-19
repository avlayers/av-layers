# `@av/mcp`

Cloudflare Worker serving the forecast to AI assistants over the
[Model Context Protocol](https://modelcontextprotocol.io). Add
`https://mcp.windmark.app/mcp` as a remote MCP server; no key.

```sh
pnpm test apps/mcp
pnpm --filter @av/mcp build      # bundle cap 667,000 B
```

## Tools

[server.ts](src/server.ts) registers the tools; [forecast.ts](src/forecast.ts)
builds their answers from [`@av/client`](../../packages/client/README.md), the
same code the app runs. Every tool is read-only.

| Tool | Answers |
|---|---|
| `catalog` | Models, coverage, run times and horizons; which model Auto uses at a place; what each field and verdict means |
| `point` | 1-7 local days at a place: day stars, each hour's verdict, hazards, wind, gust, top of lift, cloudbase, climb, rain; app links |
| `column` | The sounding at a place and hour |

Each day carries its own `basis` (model, run, age, next cycle): Auto picks per
day as the app does at 18:00, then 13:00. Days past every hourly map are
3-hourly outlook days. Heights are above sea level or above model ground;
terrain reads stay in the app ([#1153](https://github.com/avlayers/av-layers/issues/1153) D4).
[instructions.ts](src/instructions.ts) tells the assistant how to read and word
the answers. Use cases and later tools: [#1153](https://github.com/avlayers/av-layers/issues/1153).

## Spend cap

A tool call reads the API over the `API` service binding and passes the
caller's `CF-Connecting-IP`, so the API's per-address rate limits apply. Each
API request is one unit. The `Budget` Durable Object ([budget.ts](src/budget.ts))
refuses a call once the month, the UTC day, or the caller's share of the day is
spent; the assistant gets a tool error saying so. Calls running at once all
pass the check, so a cap overshoots by at most their API requests (200 each).
Hosted assistants call from their platform's addresses, so their users share
one address's day share and rate limit: the price of keyless access. Units cost at most $2 per
million (Worker requests and CPU on both Workers, R2 reads, the ledger calls),
so the owner's $20 a month is 9,000,000 production units and 1,000,000 staging
units. Production starts at 4,500,000 until usage is measured.

| Var ([wrangler.json](wrangler.json)) | Meaning |
|---|---|
| `AV_MCP_MONTHLY_UNITS` | Units per calendar month (UTC) |
| `AV_MCP_DAILY_UNITS` | Units per UTC day: the month over 15 |
| `AV_MCP_IP_SHARE` | Largest share of a day one address may spend |

`CALL_LIMITER` allows 600 requests a minute per address. A call stops after
200 API requests.

## Deploy

The [deploy](../../docs/operations.md#deploy-the-api-and-clients) workflow
deploys this Worker after the API and Pages, passes `AV_APP_ORIGIN` and
`AV_DEPLOYMENT_ID`, and checks `/healthz`, `tools/list` and one `point` call. A
failed check rolls it back and warns; the release stays green. Production answers on the `mcp.windmark.app` custom
domain, staging on `windy-av-mcp-staging` at workers.dev.
