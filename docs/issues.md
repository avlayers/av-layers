# Issues

How engineering issues are written, labelled and picked up in `av-layers`, `av-wrf`,
`av-stations` and `av-clock` (private). Pilots report through the short
[forms](https://github.com/avlayers/av-layers/issues/new/choose), and those issues stay as they
are until triage. An older issue moves to this format when someone touches it.

## Titles

```text
<type>(<scope>): <imperative summary>
```

Up to 72 characters. The scope is the part after `area:` [below](#area-one-or-two), or something
narrower: `batch`, `mcp`, `archive`, `windgram`, `clock`, `stations`, `ci`. Leave it out when the
change spans the repository.

| Type | Kind | For |
|---|---|---|
| `fix` | `bug` | A defect, regression, broken UI or wrong calculation |
| `feat` | `enhancement` | Something new that a user sees or can do |
| `perf` | `enhancement`, or `bug` for a regression | Latency, memory, bundle size, storage reads, build cost |
| `sec` | `bug` for a defect, `chore` for hardening | Hardening that can be public, CSP, CORS, rate limits, supply chain, licences |
| `docs` | `documentation` | Documentation |
| `chore` | `chore` | Clean-up, dead code, CI, tooling |
| `research` | `enhancement` | A data study, replay or design spike before the work |

- `fix(map-ui): sync field overlays atomically in selectLayer`
- `research(wrf): calibrate IFS_GUST_COEFF against 30-day station residuals`

## Security disclosures

All but `av-clock` are public. Report an active vulnerability, a leaked secret, a way around
authentication or a way to drain a quota [in private](../SECURITY.md). An agent that finds one
stops and tells the maintainer that way. A public `sec` issue is for hardening, licences, and
what is left after the fix.

## Labels

A triaged issue has one priority, one kind, one or two areas, and at most one readiness gate.

### Priority (exactly one)

| Label | Meaning |
|---|---|
| `P0:launch-blocker` | Has to land before the public launch, or repairs production safety |
| `P1:pre-launch` | Safety, offline, security or operations work for the launch |
| `P2:post-launch` | New ground, hardening or polish after it |
| `P3:later` | Exploration, or work that waits for budget |

### Readiness gate (at most one)

| Label | Meaning |
|---|---|
| `ready:llm` | One PR can start now. The issue is checked against its base and has every section [below](#description-structure). See [parallel work in av-layers](#parallel-work-in-av-layers). |
| `needs:owner-decision` | Waits for a call on product, cost, licence or access |
| `needs:design` | Waits for renders, a layout or an architecture |
| `needs:data-study` | Waits for observations, flight logs or a benchmark |

An umbrella over decided work has no gate. Leave the gate empty if work cannot start
until another PR lands or deploys. Record any required decision, render or study before
applying `ready:llm`.

### Area (one or two)

| Label | Scope |
|---|---|
| `area:map-ui` | Map rendering, overlays, controls, cards |
| `area:route` | Route planner, its profile and timing, sharing, XCTrack export |
| `area:launches` | Sites, launch wind fit, search, and stations |
| `area:airspace` | Airspace tiles, height limits and display |
| `area:offline` | Service worker, packs, start without a connection |
| `area:meteo` | Soaring methods, Windgram, Sounding, Meteogram, stars |
| `area:wrf` | WRF domains, physics and publishing |
| `area:api-ops` | Workers, forecast builds, storage, av-clock, CI and deploys |
| `area:security` | Hardening, limits, supply chain, secrets, licences |

### Kind (exactly one)

`bug`, `enhancement`, `chore` or `documentation`, by the [type](#titles).

## Description structure

A `ready:llm` issue has these sections. One that a user sees also names the role or review seam in
[pilot workflows](pilots.md) that it serves.

```markdown
## Problem
Symptom, reproduction or observation, the base SHA (`main` or a pinned parent PR), `file:line` anchors,
and the intent lines (docs/review.md#stages).

## Scope
The change, one concern.

## Guardrails
Invariants, tests to keep, budgets, pitfalls, and review depth and lenses.

## Acceptance
The tests and commands that close the issue.

## Dependencies
For each dependency, link `avlayers/<repo>#<n>`, say what waits (start, merge or
activation) and how to tell when it can proceed. Omit this section if independent.
```

## Workflow

**Triage.** An issue without a priority is new. Reproduce it, add priority, area and kind, then
apply the [readiness gate](#readiness-gate-at-most-one) that fits.

**Claim.** An agent takes only `ready:llm` issues that nobody is assigned to and that have no linked
pull request. Before it edits code, it:

1. looks for an active worker in the comments and in open pull requests that mention `#<n>`
2. verifies dependencies, the base SHA and anchors on `HEAD`. Outside `av-layers`, wait
   for upstream issues to close and deploy unless either order is safe
3. assigns itself (`gh issue edit <n> --add-assignee @me`), comments with its branch and session
   ID, and reads the comments again. If an earlier claim is active, it takes another issue. It
   removes its own assignment only if that claim is from another account.

**Demote.** If a dependency blocks starting, a decision, design or measurement is missing,
or the issue needs multiple PRs, comment with the blocker or options, remove `ready:llm`, add the
`needs:` label if one fits, and unassign. Unlink a pull request that closes unmerged, else
`-linked:pr` hides the issue. If `main` already has the fix, comment with its SHA and close.
Without the permission for any of this, comment and tell a maintainer.

**Split.** One issue and one pull request per concern and per repository. An umbrella ticks its boxes
as they merge. After an upstream PR opens, merges or deploys, search for
`"avlayers/<repo>#<n>" in:body` and promote what it unblocks.

**Link.** `Closes #<n>` or `Closes avlayers/<repo>#<n>`. For a part, `Part of` instead. The target
repository sets the title and the checks.

### Parallel work in av-layers

- **Independent.** Target `main`. Give workers separate files where possible. A shared
  umbrella, lockfile or documentation page alone does not require a stack.
- **Needs code.** Prefer a small compatible change that both PRs can use. If one PR
  needs another's code now, pin the parent PR and SHA in the issue. Use a
  [GitHub stack](https://docs.github.com/en/pull-requests/get-started/stacked-prs-quickstart)
  in this repository, usually two or three PRs. One agent owns restacking. Review
  and test each diff, land from the bottom and recheck any changed layer. If the parent
  stalls, move independent work back onto `main`.
- **Needs a deployment.** Build against fixtures when the contract is known. If both
  versions work, land the compatible part now. Hold the dependent change until the
  live service runs the upstream revision and passes the named check. A push to
  `main` starts a [production deploy](operations.md), so split activation out when needed.
- **Needs a decision or evidence.** Keep the affected issue gated. Split out any
  independent work and give it its own acceptance checks.

Use the [merge queue](development.md#merge-queue) for eligible PRs.

## Queries

```sh
queue() {
  for r in av-layers av-wrf av-stations av-clock; do    # || true: av-clock needs a private token
    echo "== $r"; gh issue list -R "avlayers/$r" --limit 100 --search "$1" || true
  done
}
P='"P0:launch-blocker","P1:pre-launch","P2:post-launch","P3:later"'
GATE='"needs:owner-decision","needs:design","needs:data-study"'

queue 'label:"P0:launch-blocker" label:"ready:llm" no:assignee -linked:pr'    # to claim, by priority
queue "label:$GATE"                                                           # waits for a decision, design or study
queue "label:$P -label:\"ready:llm\",$GATE"                                   # waits for other work, or is an umbrella
queue "-label:$P"                                                             # to triage
```
