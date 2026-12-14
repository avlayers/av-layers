# Issue convention

Engineering issues across `avlayers/av-layers`, `avlayers/av-wrf`,
`avlayers/av-clock`, and `avlayers/av-stations` share one title format, one
orthogonal label set, and one body structure so maintainers and LLM agents can
filter, parallelize, and ship atomic PRs directly from the backlog.

Pilot-facing reports keep the forms linked from the app's About menu
([bug.yml](../.github/ISSUE_TEMPLATE/bug.yml) and
[forecast.yml](../.github/ISSUE_TEMPLATE/forecast.yml)). Engineering tasks use
[work.yml](../.github/ISSUE_TEMPLATE/work.yml).

## Titles

Use a conventional prefix and imperative summary, 72 characters or fewer:

```text
<type>(<scope>): <imperative summary>
<type>: <imperative summary>
```

| Prefix | Use for |
|---|---|
| `fix` | Incorrect behavior, safety or trust defect, or regression |
| `feat` | New pilot capability, forecast product, or API surface |
| `perf` | Latency, memory, bundle size, R2 read/write, or compute reduction |
| `sec` | Security, privacy, CSP, rate limiting, CORS, secrets, or licensing |
| `chore` | Cleanup, dead-code removal, CI/workflow, dependency, or doc maintenance |
| `research` | Data study, replay validation, or design spike before implementation |

`<scope>` names a concrete area or component (`route`, `offline`, `launches`,
`windgram`, `wrf`, `clock`, `api`, `ci`). Pilot forecast reports keep the
`Forecast: ` prefix from `forecast.yml`.

Examples:

- `fix(map-ui): sync field overlays atomically in selectLayer`
- `perf(api): raise RRFS framesPerShard to cut /profile R2 reads`
- `sec(stations): cache and rate-limit /live, /history, and /climatology`
- `research(wrf): calibrate IFS_GUST_COEFF against 30-day station residuals`

## Labels

Every open engineering issue carries one priority, one readiness gate, one or
two areas, and one kind. All four `avlayers` repositories use the exact same
label names.

### Priority (exactly one)

| Label | Meaning |
|---|---|
| `P0:launch-blocker` | Must land before public launch or restores broken production safety/ops |
| `P1:pre-launch` | High-priority safety, offline, security, or operational fix for launch |
| `P2:post-launch` | Post-launch differentiator, hardening, or polish |
| `P3:later` | Later roadmap, exploratory research, or budget-gated work |

### Readiness gate (exactly one)

| Label | Meaning |
|---|---|
| `ready:llm` | Self-contained, verified against `main`, atomic 1-PR scope with file anchors, guardrails, and acceptance checks |
| `needs:owner-decision` | Blocked on a product, cost, licensing, or cloud/repo account call |
| `needs:design` | Requires UI renders, UX layout, or architecture spec before coding |
| `needs:data-study` | Requires observational, flight-log, or benchmark measurements first |

Autonomous LLM workers pick only `ready:llm` issues. Flip `needs:*` to
`ready:llm` only after recording the decision, render, or study outcome in the
issue body.

### Area (one or two)

| Label | Scope |
|---|---|
| `area:map-ui` | MapLibre/deck.gl rendering, overlays, controls, and card layout |
| `area:route` | XC Route Planner, profile, timing, sharing, and XCTrack export |
| `area:launches` | Flying sites, launch wind fit, search, and live station verification |
| `area:airspace` | OpenAIP airspace tiles, altitude limits, and profile/map display |
| `area:offline` | Service worker, IndexedDB packs, and cold offline restart |
| `area:meteo` | Soaring derivations, Windgram, Sounding, Meteogram, and star ratings |
| `area:wrf` | Regional WRF domains, physics, postprocessing, and Zarr publishing |
| `area:api-ops` | Cloudflare Worker API, R2 storage, `av-clock`, and CI/deploy |
| `area:security` | Secrets, CSP, rate limiting, CORS, supply chain, and licensing |

### Kind (one)

`bug`, `enhancement`, or `chore` (plus `documentation` or `dependencies` when
applicable).

## Description structure

Every `ready:llm` issue fits one PR and contains four short sections (plus
optional `## Dependencies`):

```markdown
## Problem
Exact symptom, reproduction or observation, pinned `main` SHA, and `file:line`
anchors.

## Scope
Concrete change required. Keep one concern per issue.

## Guardrails
Invariants, existing tests, bundle/memory budgets, or known pitfalls to preserve.

## Acceptance
Exact unit/integration/Playwright tests or commands that close the issue.

## Dependencies
Depends on `avlayers/<repo>#<n>` (omit when unblocked).
```

## Lifecycle and workflow

- **Keep `ready:llm` atomic.** Split multi-item audit or roadmap umbrellas into
  one `ready:llm` issue per PR. Keep umbrella issues strictly for `needs:*`
  tracking and check off completed items as PRs merge.
- **Avoid parallel file collisions.** Assign parallel agents to issues with
  disjoint `area:*` labels (or separate repos).
- **Link PRs to issues.** Use `Closes #<n>` (or `Part of #<n>`) and match the
  PR title to the issue's `<type>(<scope>):` prefix.
- **Keep issues current.** When a PR ships or invalidates a checklist item in an
  umbrella issue, update the checkbox in the same session.

## Queries

Pull the active agent queue across all four repositories:

```sh
for r in av-layers av-wrf av-clock av-stations; do
  gh issue list -R "avlayers/$r" --label "P0:launch-blocker,ready:llm"
done
```

Pull the next pre-launch wave:

```sh
for r in av-layers av-wrf av-clock av-stations; do
  gh issue list -R "avlayers/$r" --label "P1:pre-launch,ready:llm"
done
```

Filter work waiting on owner calls, designs, or data studies:

```sh
gh issue list -R avlayers/av-layers --label "needs:owner-decision"
gh issue list -R avlayers/av-layers --label "needs:design"
gh issue list -R avlayers/av-layers --label "needs:data-study"
```
