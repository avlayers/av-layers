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

The example uses the 2025 protocol. Accept both `application/json` and
`text/event-stream` to avoid 406. The SDK returns one `data: {...}` event.
HTTP errors and rate-limit refusals can arrive as plain JSON.
The 2026-07-28 protocol uses plain JSON with `Mcp-Method`, `Mcp-Name`
where applicable and a `_meta` envelope.

## Tools

[server.ts](src/server.ts) registers the read-only tools. [Run selection](src/runs.ts)
and the [site catalogue](src/site-catalogue.ts) use the app's [`@av/client`](../../packages/client/README.md).

| Tool | Answers |
|---|---|
| `catalog` | Models, coverage, run times and horizons; which model Auto uses at a place; the glossary's keys. `words` explains the fields and verdicts asked; `model` lists that model's runs still readable |
| `resolve` | A launch or town `name`, or the launches within `radius_km` of `lat`/`lon`, optionally filtered by two-letter `country`, to candidates with coordinates, region and country, each launch's height and wind directions, and attribution |
| `point` | 1-7 local days at a place: day stars, flying windows or what kept the day out, summary, rain before sunrise, sunrise and sunset, app link for mapped hours; for one day or on request each hour's verdict, hazards, wind, gust, top of lift, cloudbase, climb, rain, temperature; past days (up to 21 days back, 14 a call) at a named launch from the kept run's launch file |
| `find` | The named launches within a radius, ranked for 1-7 days by their flying window, with what kept the others out; past days (up to 21 days back, 14 a call) from the runs kept for them, as the forecast gave them |
| `compare` | Every model at one place for 1-3 days from today: whether independent model families agree on a flying window, what splits them, and how the last runs moved |
| `area` | Storm bolts, rain and convergence lines. Request `parts: ["lift"]` for hourly compass sectors of median thermal velocity in daylight |
| `column` | The sounding at a place and hour, or through a day |
| `reach` | XC map by hour or civil day. With an open departure and pilot pace, one line along the map bearing or downwind |
| `suggest` | Ranked tasks from the optimizer on a solar day, including ground schedule, score and departure. Explicit `include_controlled` marks every proposal and linked task with `check_clearance` |
| `route` | A linked task or ordered points at a given pace. Add legs, deadline, fixed hour, Wave, horizontal crossings or a confirmed pickup |

For `reach` by date, `map` covers the civil day. `map.linked_map` gives the
solar-day reading at the link when it differs.

For a new task, ask `suggest` with a wing and coordinates. Keep each proposal's
wind and conditional danger-area warnings with it. The optimizer uses
the supplied launch altitude, then the site catalogue, then model ground. Check `point` at
the actual start and pass the chosen `app_url` to `route`. Keep the model and
run. A changed schedule needs a fresh pace and basis. Read `first_issue`
before using arrival times. Cached previews cover nearby scenarios. Call
`route` again for an exact time or pace.

The pinned app link opens v1. A confirmed pickup can add a v2 driver link
on the latest forecast. A changed run invalidates the linked optimizer
schedule. Windmark owns glide, export, QR and offline maps.

Enable horizontal airspace intersections only with redistribution approval
and a verified release in `AV_MCP_AIRSPACE_TAG`. The [reader](src/overlays.ts)
checks the release age and returns attribution, gaps and unchecked limits.

The [question set](eval/README.md) scores answers given with these tools.

Ask the pilot to choose among matches or confirm a similar spelling. A
`truncated` list needs a narrower name or country. Empty `candidates` means no
match. Keep the attribution. Give a launch's `restriction` before its weather
or task, even with pilot wind limits. Use launch coordinates for forecasts.

Each isolate reads the [versioned site index](../preview/src/features/sites/README.md)
from `AV_APP_ORIGIN` on demand. One verified index stays warm. Missing or
mismatched releases during deploy or rollback make `resolve`, `find` and past
days on `point` unavailable.
The next lookup retries. A cold or warm lookup costs one unit.
A name lookup also reads its launches' z6 site tiles from there, 4 at a time
under a 1.5 s deadline; a failed or late tile answers `wind_directions:
"not_read"`. Near mode reads its tiles under the same deadline, and a failure
there is the catalogue-unavailable error. Tiles cost nothing more.

[`find`](src/find.ts) reads the run's [launch file](../../docs/operations.md#launch-file),
four zoom 8 tiles at a time, and falls back to the newest earlier run that has
one, then to the global model. It costs about one unit a tile and run: 10-20
for 200 km, at most 130 ranked tiles a call, and asks for no more after 25 seconds.
Launches and days it could not read are marked in the answer. The worst search in the Alps
(300 km, 1,972 launches, 7 days) takes about 2 s of CPU in Node, which the
spend cap does not count.

Past days on `find` and `point` come from the API's
[launch history](../../docs/operations.md#launch-file), one run a day
([history.ts](src/history.ts)). Production history starts on 27 December 2026;
earlier days answer `not_kept`, with `kept_since`. `issued_days_before` reads the run made 1-6 days
before each past or coming day instead. A past `find` costs one unit a tile and day; without
`radius_km` it takes the widest of 200, 100 or 50 km that fits its 130 tiles.
[`area`](src/area.ts) reads map fields in at most 40 requests, and
[`compare`](src/compare.ts) plans at most 120 for its forecast reads.

The tools read heights above sea level or model ground. `point` defaults to
three local days of summaries; one day, or `detail: "hours"`, lists hours, and
`include_night: true` lists every hour the run has (two days by default). An
argument a tool does not take is refused by name. `point`, `find` and `compare`
share one rule for the hours that count ([hours.ts](src/hours.ts)): `goal`, the
pilot's own `limits` and the local hours `between`. `compare` refuses goal
`wind`. `point` reads a launch's height and facing from the site catalogue
within 100 m; `launch_altitude_msl_m` gives a height. Goal `wind` checks only
that the wind fits the slope.
Goal `xc` keeps soaring's launch hours and ranks days and launches by the stars
above 1 summed over the good hours a flight from there can reach; its days come
from one model, so that they compare.
Two to six `places` answer in one call ([places.ts](src/places.ts)), at most 14
place-days or 24 listed hours. `point` reads only the asked days' hours of a
run. Auto tries 18:00 then 13:00 local for each day, then the GFS outlook.
Three-hourly outlook points lack the launch gust check and can only return
`warning` or `unknown`.

A forecast day's `run` identifies its entry in `runs`, including the model,
data age, next cycle and model ground height. Pass both `model` and `run` to
`point`, `area`, `column`, `reach`, `suggest` or `route` to reuse that forecast. Use the hour's `valid_utc`
as `column`'s `time`. [instructions.ts](src/instructions.ts) describes how to
brief the results.

Send one JSON-RPC message per POST to `/mcp` from any origin, without a
session ID. Batches get 400 and `GET` or `DELETE` gets 405.
[`CALL_LIMITER`](../../docs/serving-budgets.md#object-caps-rate-limits-and-paging)
counts tool calls per caller. Handshakes, listings and notifications pass
through. A limited call returns a tool error asking the caller to wait a minute.

## Spend cap

The Worker forwards `CF-Connecting-IP` through the `API` service binding.
The API's own per-address limits still apply. Hosted assistants share their
platform's address, rate limit and day allowance (IPv4 address or IPv6 /64).

The [meter](src/upstream.ts) charges every attempt. A route pack costs eight
units for shard reads, an estimate reserves the API subrequest ceiling, and
other reads cost one. The optimizer runs once. Planning calls hold all
[map slots](src/area.ts) and share the 200-request ceiling. Each admitted tool call
costs at least one. Before work starts, the [ledger](src/budget.ts) reserves
the [maximum per call](src/upstream.ts) against the month, UTC day and
caller's share. It releases unused units on settlement. The [gate](src/gate.ts)
remembers refusals until the next reset or one minute, whichever comes first.

The ledger schedules writes after 10 s, leaving out active reservations.
A restart loses unflushed counts and reservations. A late settlement charges
actual usage. Unsettled reservations lapse after five minutes.

The [$20 monthly budget](../../docs/decisions/0010-mcp-server.md) assumes
$2 per million units and reserves $4 for Durable Object time and requests
outside tool calls. That allows up to 7 million production and 1 million
staging units. [Configured limits](wrangler.json) start lower in production.
Handshakes, listings, notifications, refusals and invalid
requests still incur Worker charges. Use zone rate limiting on both custom
domains to intercept floods before the Worker.

| Var ([wrangler.json](wrangler.json)) | Meaning |
|---|---|
| `AV_MCP_MONTHLY_UNITS` | Units per calendar month (UTC) |
| `AV_MCP_DAILY_UNITS` | Units per UTC day |
| `AV_MCP_IP_SHARE` | Largest share of a day one caller may spend |

## Deploy

The [deploy](../../docs/operations.md#deploy-the-api-and-clients) workflow
deploys this Worker after the API and Pages. It passes `AV_APP_ORIGIN`,
`AV_API_ORIGIN` and `AV_DEPLOYMENT_ID` and checks `/healthz`, `tools/list`,
`point`, `resolve`, `find`, `compare` and `reach`. A failure triggers rollback when
possible and leaves the release green. A production failure opens an issue that
closes after a successful MCP deploy. A first deploy may still be waiting for a certificate.

Production uses `mcp.windmark.app` and staging uses `mcp-staging.windmark.app`.
Both disable workers.dev and preview URLs.
