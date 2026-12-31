# `@av/mcp`

Gives AI assistants the forecast over the
[Model Context Protocol](https://modelcontextprotocol.io).

## Connect

- **Claude, or ChatGPT in developer mode:** add a custom connector with the URL
  `https://mcp.windmark.app/mcp` and no authentication.
- **Claude Code:** `claude mcp add --transport http av-layers https://mcp.windmark.app/mcp`
- **Cursor and others set up by file:**
  `{"mcpServers":{"av-layers":{"type":"http","url":"https://mcp.windmark.app/mcp"}}}`

By hand, send one JSON-RPC message per `POST` and accept both content types:

```sh
curl -s https://mcp.windmark.app/mcp -H 'content-type: application/json' -H 'accept: application/json, text/event-stream' \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/call","params":{"name":"point","arguments":{"lat":46.5,"lon":10,"days":1,"detail":"day"}}}'
```

## Tools

| Tool | Answers |
|---|---|
| `resolve` | Which launch or town |
| `point` | The flying forecast at one place or a few |
| `find` | Which launches around a place fly, day by day |
| `area` | Storms, rain, convergence and lift around a place |
| `column` | The air above a place |
| `compare` | Whether the models agree |
| `reach` | How far a wing gets across country |
| `suggest` | Which tasks work from a launch |
| `route` | The forecast at arrival along a task |
| `catalog` | The models and runs, and what a field or verdict means |

All are read-only. `tools/list` describes each one with its arguments and limits.
`point` and `find` also answer for past days, from the
[launch history](../../docs/operations.md#launch-file). The
[question set](eval/README.md) scores what assistants make of the answers.

`route` finds airspace crossings once `AV_MCP_AIRSPACE_TAG` names a verified
[release](../../docs/operations.md#airspace-data). Set it only with approval to
redistribute the data.

## Spend cap

One API request costs one unit, a route pack 8 and a search for tasks 4 plus its
R2 reads (`x-av-r2-reads`, up to 290, or 290 without the header), retries
included. Every tool call costs at least one.
A call reserves its maximum before it runs and returns what it did not use, so
calls running at once stay within the cap. Once the month, the UTC day or the
caller's share of the day is spent, further calls are refused.

The [$20 monthly budget](../../docs/decisions/0010-mcp-server.md) assumes $2 per
million units and reserves $4 for the ledger and for requests outside tool calls.
That allows 7 million units in production and 1 million in staging.
`AV_MCP_MONTHLY_UNITS`, `AV_MCP_DAILY_UNITS` and `AV_MCP_IP_SHARE` set the limits,
lower in production for now.

Hosted assistants share their platform's address, and with it one share of the day.
Handshakes, listings and refused calls cost no units but still incur Worker
charges, so use zone rate limiting on both domains against floods.

## Deploy

[Operations](../../docs/operations.md#deploy-the-api-and-clients) releases it last.
Production is `mcp.windmark.app`, staging `mcp-staging.windmark.app`.
