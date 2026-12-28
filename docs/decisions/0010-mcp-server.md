# 0010: Serve assistant tools from a separate MCP Worker under a spend cap

**Status:** accepted, 2026-12-20

## Context

Pilots want to ask an assistant "where should I fly this weekend" without
opening the app ([#1153](https://github.com/avlayers/av-layers/issues/1153)).
The answer needs the app's judgements (Auto's model pick, stars, hour checks,
outlook days), which live in `@av/client`. The tools are public and keyless, so
anyone can spend the owner's Cloudflare bill.

## Decision

- [apps/mcp](../../apps/mcp/README.md) is its own Worker. It runs `@av/client`
  against the API over a service binding, forwarding the caller's address so the
  API's per-address limits hold.
- `@modelcontextprotocol/server` serves the 2026-07-28 stateless protocol and
  the 2025 stateless fallback. It brings classic zod; the MCP bundle has its own
  cap, and the API bundle stays free of it.
- One Durable Object ledger counts API requests per month, UTC day and caller
  address, and refuses tool calls past the caps the owner set ($20 a month,
  2026-12-18).

## Consequences

- The API bundle, its routes and its rate limits are unchanged.
- Each tool call costs two Durable Object calls besides its API reads, and is
  charged at least one unit for them.
- Cloudflare has no hard spend cap: requests that reach no tool need a WAF
  rate-limiting rule and a billing alert on the account.
- Hosted assistants share their platform's addresses, so their users share one
  address's day share and rate limit.
- A call holds its most units before it runs, so a caller near its share is
  refused a little early.
- Answers use model ground; terrain-corrected heights wait for a server DEM
  decoder.

## Revisit when

- Usage approaches the cap, or the owner changes it.
- Assistants need sign-in, per-user quotas or a builder key.
- The SDK drops the 2025 fallback or the protocol revision changes.
