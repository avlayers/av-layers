# Issues

Shared convention for engineering issues across `av-layers`, `av-wrf`,
`av-stations`, and `av-clock` (private). This document owns issue title
prefixes, labels, description layout, autonomous pickup rules, and triage
queries.

Pilots file app defects and forecast misses through the short forms
([bug.yml](../.github/ISSUE_TEMPLATE/bug.yml),
[forecast.yml](../.github/ISSUE_TEMPLATE/forecast.yml)) or blank issues.
Contributors and maintainers file scoped engineering work with
[work.yml](../.github/ISSUE_TEMPLATE/work.yml) or `gh issue create`. Existing
issues migrate to this format when touched.

## Titles

Format new engineering issue titles as:

```text
<type>(<scope>): <imperative summary>
```

Keep titles at or under 72 characters. Omit `(<scope>)` when a change spans the
whole repository (`<type>: <imperative summary>`).

| Type | Kind label | Use for |
|---|---|---|
| `fix` | `bug` | Defect, regression, broken UI, or incorrect calculation |
| `feat` | `enhancement` | User-visible feature or new capability |
| `perf` | `enhancement` (or `bug` for regressions) | Latency, memory, bundle size, R2 reads, or build cost |
| `sec` | `bug` (defect) or `chore` (hardening) | Non-sensitive hardening, CSP, CORS, rate-limit policy, supply chain, or licensing |
| `docs` | `documentation` | Documentation, architecture, or runbook updates |
| `chore` | `chore` | Cleanup, dead-code removal, CI/workflow, or tooling maintenance |
| `research` | `enhancement` | Data study, replay validation, or design spike before implementation |

Prefer an `area:*` suffix (from the Area table below) or a narrower component
(`batch`, `windgram`, `clock`, `stations`, `ci`). Pilot submissions from
`bug.yml`, `forecast.yml` (`Forecast: `), and blank issues stay free-form until
triaged.

Examples:

- `fix(map-ui): sync field overlays atomically in selectLayer`
- `perf(api-ops): raise RRFS framesPerShard to cut /profile R2 reads`
- `sec(api-ops): tighten Worker CSP and CORS allowlist`
- `research(wrf): calibrate IFS_GUST_COEFF against 30-day station residuals`

## Security disclosures

`av-layers`, `av-wrf`, and `av-stations` are public repositories. Report active
vulnerabilities, leaked secrets, auth bypasses, or exploitable quota-drain
paths privately following [SECURITY.md](../SECURITY.md): use **Security →
Report a vulnerability** when enabled, or open an issue asking for a private
contact with technical details omitted. Autonomous agents discovering an active
vulnerability or leaked secret stop and escalate privately to the maintainer.
Reserve public `sec` issues for non-sensitive hardening, licensing, and
post-remediation follow-ups.

## Labels

Every triaged engineering issue carries one priority, at most one readiness
gate, one or two areas, and one kind. All four `avlayers` repositories share
these exact 21 issue labels (four `P*`, four readiness gates, nine `area:*`,
and four kind labels).

### Priority (exactly one)

| Label | Meaning |
|---|---|
| `P0:launch-blocker` | Must land before public launch or restores broken production safety/ops |
| `P1:pre-launch` | High-priority safety, offline, security, or operational fix for launch |
| `P2:post-launch` | Post-launch differentiator, hardening, or polish |
| `P3:later` | Later roadmap, exploratory research, or budget-gated work |

### Readiness gate (at most one)

| Label | Meaning |
|---|---|
| `ready:llm` | Atomic 1-PR scope, all dependencies closed and deployed, verified against `main`, with file anchors, guardrails, and acceptance checks |
| `needs:owner-decision` | Blocked on a product, cost, licensing, or account/secret provisioning call |
| `needs:design` | Blocked on UI renders, UX layout, or architecture spec |
| `needs:data-study` | Blocked on observational, flight-log, or benchmark measurements |

Omit a readiness label when an issue waits solely on an upstream dependency PR
or deploy, or when an active multi-PR umbrella tracks decided child work. Add
`ready:llm` only after dependencies merge/deploy and any decision, render, or
study outcome is recorded in the issue body.

### Area (one or two)

| Label | Scope |
|---|---|
| `area:map-ui` | MapLibre/deck.gl rendering, overlays, controls, and card layout |
| `area:route` | XC Route Planner, profile, timing, sharing, and XCTrack export |
| `area:launches` | Flying sites, launch wind fit, search, and `av-stations` providers, catalogue, and live station verification |
| `area:airspace` | OpenAIP airspace tiles, altitude limits, and profile/map display |
| `area:offline` | Service worker, IndexedDB packs, and cold offline restart |
| `area:meteo` | Soaring derivations, Windgram, Sounding, Meteogram, and star ratings |
| `area:wrf` | Regional WRF domains, physics, postprocessing, and Zarr publishing (`av-wrf`) |
| `area:api-ops` | Cloudflare Worker APIs (`av-layers`, `av-stations`), `apps/batch` ingestion and pack builds, R2 storage, `av-clock`, and CI/deploy |
| `area:security` | Hardening, CSP, CORS, rate-limit policy, supply chain, secrets hygiene, and licensing |

### Kind (exactly one)

`bug`, `enhancement`, `chore`, or `documentation`, matching the `## Titles`
table.

## Description structure

Every `ready:llm` issue fits one PR and contains four short sections plus
optional `## Dependencies` (GitHub Issue Forms render the same headings as
`###`). User-facing issues name the role or review seam in
[pilot workflows](pilots.md) they serve:

```markdown
## Problem
Symptom, reproduction or observation, pinned `main` SHA, `file:line` anchors,
and the intent lines (docs/review.md#stages).

## Scope
Concrete change required (one concern per PR).

## Guardrails
Invariants, existing tests, bundle/memory budgets, pitfalls to preserve, and
review depth and lenses.

## Acceptance
Exact unit, integration, or Playwright tests and commands that close the issue.

## Dependencies
Depends on `avlayers/<repo>#<n>` (omit when unblocked).
```

## Workflow

- **Triage incoming issues.** Incoming `bug.yml`, `forecast.yml`, blank, and
  external `work.yml` issues lack `P0..P3` labels. Confirm reproduction, add
  priority, area, and kind, and either promote to `ready:llm` with anchors and
  acceptance checks or add the matching `needs:*` label.
- **Pre-flight and claim (`ready:llm`).** Autonomous workers require triage or
  write permissions and pick only unassigned `ready:llm` issues with no linked
  PR. Before editing code:
  1. Check issue comments and open PRs mentioning `#<n>` for an active worker.
  2. Verify every item in `## Dependencies` is closed and deployed, and verify
     the pinned `main` SHA and `file:line` anchors against `HEAD`.
  3. Assign yourself (`gh issue edit <n> --add-assignee @me`), post a claim
     comment with your branch and session ID, and re-read comments to confirm
     yours is the first active claim. When an earlier active claim exists, pick
     another issue; remove yourself (`--remove-assignee @me`) when it belongs
     to a different account, and leave the assignee untouched under a shared
     account.
- **Demote when blocked.** When a `ready:llm` issue has an open dependency,
  missing owner decision, design ambiguity, missing measurements, or multi-PR
  scope, stop, comment with the exact blocker or options, remove `ready:llm`,
  add the matching `needs:*` label (or omit readiness while waiting on an
  upstream dependency or splitting multi-PR scope), and unassign. When closing a WIP PR unmerged, remove
  `Closes #<n>` or unlink it in the Development sidebar so `-linked:pr` keeps
  the issue discoverable once re-promoted. When the defect is already fixed on
  `main`, comment with the fixing SHA and close. Workers lacking label or close
  permissions comment the blocker or fixing SHA and alert a maintainer.
- **Keep `ready:llm` atomic.** Split multi-item audit or roadmap umbrellas into
  one `ready:llm` issue per PR and check off umbrella checkboxes as PRs merge.
- **Coordinate dependencies and cross-repo work.** Split multi-repo changes
  into one issue and one PR per repository. Keep downstream issues off
  `ready:llm` until upstream merges and deploys, or design dual-read
  compatibility so either merge order is safe. After merging and deploying an
  upstream issue, search open issues for `"avlayers/<repo>#<n>" in:body` and
  promote newly unblocked downstream issues to `ready:llm`.
- **Partition parallel work.** Assign concurrent workers to disjoint file paths
  (typically separate areas or repositories).
- **Link PRs to issues.** Use `Closes #<n>` (same repository),
  `Closes avlayers/<repo>#<n>` (cross-repository; auto-closes on merge to the
  default branch), or `Part of #<n>` / `Part of avlayers/<repo>#<n>` for
  partial or umbrella progress. Follow the target repository's
  `CONTRIBUTING.md`, `AGENTS.md`, or `README.md` for PR titles and checks
  (`pnpm verify` in `av-layers` and `av-stations`, `uv run verify` in `av-wrf`,
  `pnpm check` in `av-clock`).

## Queries

`av-clock` is private; `|| true` skips it cleanly when querying with a
public-only token.

Pull the claimable autonomous queue for a priority wave (replace
`P0:launch-blocker` with `P1:pre-launch` or `P2:post-launch` for later waves):

```sh
for r in av-layers av-wrf av-clock av-stations; do
  echo "=== $r ==="
  gh issue list -R "avlayers/$r" --limit 100 \
    --label "P0:launch-blocker" --label "ready:llm" \
    --search "no:assignee -linked:pr" || true
done
```

Check work waiting on owner decisions, designs, or data studies:

```sh
for r in av-layers av-wrf av-clock av-stations; do
  echo "=== $r ==="
  for gate in needs:owner-decision needs:design needs:data-study; do
    echo "--- $gate ---"
    gh issue list -R "avlayers/$r" --limit 100 --label "$gate" || true
  done
done
```

Check triaged issues with no readiness gate (dependency-blocked atomic issues
and active multi-PR umbrellas):

```sh
for r in av-layers av-wrf av-clock av-stations; do
  echo "=== $r ==="
  gh issue list -R "avlayers/$r" --limit 100 \
    --search 'label:"P0:launch-blocker","P1:pre-launch","P2:post-launch","P3:later" -label:"ready:llm" -label:"needs:owner-decision" -label:"needs:design" -label:"needs:data-study"' || true
done
```

Check untriaged incoming issues (open issues without a `P0..P3` priority
label):

```sh
for r in av-layers av-wrf av-clock av-stations; do
  echo "=== $r ==="
  gh issue list -R "avlayers/$r" --limit 100 \
    --search '-label:"P0:launch-blocker" -label:"P1:pre-launch" -label:"P2:post-launch" -label:"P3:later"' || true
done
```
