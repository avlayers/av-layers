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
| `ready:llm` | Fits one pull request. Dependencies are closed and deployed, and the issue is checked against `main` and has every section [below](#description-structure) |
| `needs:owner-decision` | Waits for a call on product, cost, licence or access |
| `needs:design` | Waits for renders, a layout or an architecture |
| `needs:data-study` | Waits for observations, flight logs or a benchmark |

An issue has no gate while it waits only for another pull request or deploy, or while it is an
umbrella over decided work. A decision, render or study goes into the issue before `ready:llm`
does.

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
Symptom, reproduction or observation, the `main` SHA it was seen at, `file:line` anchors,
and the intent lines (docs/review.md#stages).

## Scope
The change, one concern.

## Guardrails
Invariants, tests to keep, budgets, pitfalls, and review depth and lenses.

## Acceptance
The tests and commands that close the issue.

## Dependencies
Depends on `avlayers/<repo>#<n>` (leave out when there are none).
```

## Workflow

**Triage.** An issue without a priority is new. Reproduce it, add priority, area and kind, then
either complete it for `ready:llm` or add the `needs:` label.

**Claim.** An agent takes only `ready:llm` issues that nobody is assigned to and that have no linked
pull request. Before it edits code, it:

1. looks for an active worker in the comments and in open pull requests that mention `#<n>`
2. checks that every dependency is closed and deployed, and that the SHA and anchors still hold
   on `HEAD`
3. assigns itself (`gh issue edit <n> --add-assignee @me`), comments with its branch and session
   ID, and reads the comments again. If an earlier claim is active, it takes another issue. It
   removes its own assignment only if that claim is from another account.

**Demote.** On an open dependency, a missing decision, design or measurement, or more than one pull
request of work: stop, comment with the blocker or the options, take off `ready:llm`, add the
`needs:` label if one fits, and unassign. Unlink a pull request that closes unmerged, else
`-linked:pr` hides the issue. If `main` already has the fix, comment with its SHA and close.
Without the permission for any of this, comment and tell a maintainer.

**Split.** One issue and one pull request per concern and per repository. An umbrella ticks its boxes
as they merge. Work in another repository gets `ready:llm` once its upstream is deployed, or at once
if either order is safe. After an upstream issue is deployed, search for
`"avlayers/<repo>#<n>" in:body` and promote what it unblocks.

**In parallel.** Give concurrent workers separate files, usually separate areas or repositories.

**Link.** `Closes #<n>` or `Closes avlayers/<repo>#<n>`. For a part, `Part of` instead. The target
repository sets the title and the checks.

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
