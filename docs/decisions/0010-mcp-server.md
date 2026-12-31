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
- Each tool call costs two Durable Object calls besides its API reads.
- Cloudflare Workers has a monthly spend limit (alert-only or blocking) for
  Workers requests and CPU, excluding R2 and Durable Objects. The account uses
  alert-only mode alongside an account billing alert and
  [rate limits](../../apps/mcp/README.md#spend-cap); see the
  [runbook](../runbook.md#a-cloudflare-spend-alert-arrives).
- Answers use model ground; terrain-corrected heights wait for a server DEM
  decoder.

## Revisit when

- Usage approaches the cap, or the owner changes it.
- Assistants need sign-in, per-user quotas or a builder key.
- The SDK drops the 2025 fallback or the protocol revision changes.
