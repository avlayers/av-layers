# Review lenses

Every plan and pull request in `av-layers`, `av-wrf`, `av-clock`, and
`av-stations` is reviewed at a depth matched to its risk, through the lenses
its change touches, with evidence. [Pilot workflows](pilots.md) owns the
users; this file owns the lenses, depth, routing, stages, conflict order, and
owner decisions.

## Depth

Pick the first row that matches. Depth follows what the change can break,
whatever its size.

| Depth | When | Review |
|---|---|---|
| **Redesign** | A view's layout is replaced, or more than one job it serves moves or goes | The [redesign](#redesign) steps, once per umbrella. |
| **Small** | The issue's whole change stays behind one module's public surface: no exported type, contract, stored or URL format, state ownership, or async path changes; no forecast value, hazard, default, or meaning of a colour or state changes; no element is gained, lost, or reordered on a Gate 0–1 surface; and no [plan trigger](#stages) fires. Also a patch or minor bump of an existing dependency | The author checks the closest lens's block list, attaches the stage 3 screens when pixels change on a Gate 0–1 surface, and writes one intent line and the balance line. No reviewer. |
| **Standard** | No plan trigger | One fresh reviewer wears the Steward and the [routed](#routing) lenses and records the balance verdict. A `block` or `fix` gets one fix check by the same reviewer. |
| **Deep** | Any plan trigger | Plan: one fresh reviewer for each lens whose trigger fired (Forecaster for a forecast method, rating, or hazard calibration; Platform architect for cross-repo, API, URLs, pack format, dependency, or infrastructure; Pilot panel and Interaction designer for a route or view; TypeScript engineer for state ownership or a package boundary) and one wearing the Steward and the other routed lenses, which also checks the revised plan once. Change: as Standard. |

- A pull request under a reviewed umbrella plan, a redesign included, is Small
  or Standard by its own diff. A trigger the plan did not cover reopens the
  plan.
- At Standard and Deep, a separate Forecaster reviews the change when forecast
  values move, and a separate Pilot panel when a Gate 0–1 surface gains,
  loses, or reorders an element. The Standard reviewer drops those lenses and
  records the balance verdict after they report.

## Reviewers

- Above Small the reviewer is a fresh subagent given the intent, the plan or
  diff, the author's attached evidence, its lens sections, and the docs they
  link. Where the harness has no subagent tool, write each lens's findings
  before reading the next and mark the pull request `self-run`.
- A reviewer reads the attached evidence and reruns a command only to settle a
  doubtful claim.
- A finding names its lens, severity, location (`file:line` or screen), and
  fix: `block` (on the lens's block list), `fix` (a concrete defect), or `note`
  (optional).
- Every verdict lists what was checked and its single riskiest point. A clean
  verdict without that list is void. A check that could not run is
  `unverified`; on a Gate 0–1 surface or a safety state it counts as `fix`
  until run or accepted as an open risk in the balance verdict.
- Each finding is fixed or rebutted once with evidence. The fix check reads
  only the fix diff and the rebuttals. What is still open after it, the
  Steward lens rules on under the [conflict order](#conflicts) and records as
  a trade-off, including any block it overrides.
- **Owner-directed changes.** When the owner's own words in the session or
  issue dictate the change, quote them as the intent. They cover what they
  say; additions are reviewed as usual. Lenses review how it is built, and a
  triggered plan review covers build order and risk with one reviewer. A lens
  that sees harm in the instruction puts one note at the top of `## Review`
  and in the reply to the owner, and the work proceeds.

## Lenses

A Gate 0–1 surface is `/launches/<slug>`, `PointCard`, the map launch pins,
and the first screen a shared link opens.

### Steward

The owner's proxy on every reviewed change.

- **Asks:** Does the change reach the impact it was opened for, for the named
  role or need? Is it the smallest change that does? Does it fit the whole app
  and make the next step in [the roadmap](roadmap.md) or the umbrella plan
  easier?
- **Blocks:** missing intent; scope beyond the intent; cost moved elsewhere
  (code, bytes, pilot attention, cloud spend); new surface with no current
  caller; a second way to do an existing job outside a
  [redesign](#redesign) migration; a feature that works but reads as bolted
  on, with its own vocabulary, pattern, or visual language.

### Pilot panel

Walks role 6, then every role the touched
[seams](pilots.md#review-seams) list, through their
[gate](pilots.md#decision-gates) tasks on the `pnpm preview:screens` phone
viewports (`narrow`, `short`), and on desktop for roles that use one. It counts
taps and reading steps per gate.

- **Asks:** Does each role clear its gates with fewer taps and less reading?
  Does the display match the app's own computed state, so that out of sector,
  a gust, shear, or hazard flag, or a missing or stale input reads as marginal
  or unknown?
- **Blocks:** a slower Gate 0–1 answer; site, instant, model, or units lost
  between doors; a flagged, missing, or stale state that reads as flyable.

### Forecaster

An operational soaring meteorologist; owns hazard and rating calibration and
meteorological terms, symbols, and units.

- **Asks:** Is each value physically right at its height, UTC instant, and
  model, and identical across `PointCard`, map, `Windgram`, `Sounding`,
  `RoutePlanner`, and `Stars`? Do late, partial, or stale cycles read as
  unknown? Does a badge fire so often on flyable days that pilots learn to
  ignore it? Probe thermal strength against the boundary-layer scheme,
  cloudbase from LCL versus top of lift, foehn, lee, sea breeze, and
  overdevelopment timing.
- **Blocks:** forecast values changed without bumping the version that keys
  them (`*_METHOD_VERSION` in [`layers.ts`](../packages/contracts/src/layers.ts),
  method ids in [`methods.ts`](../packages/contracts/src/methods.ts),
  `PROFILE_DIAGNOSTIC_VERSION`, `*_STAR_METHOD_VERSION`) and before/after
  values from a real build at named cases (site, UTC instant, model); a rating
  or badge computed over a missing input; a displayed quantity without its
  unit, level, and valid time reachable; precision finer than its method
  supports; a term or symbol that differs from the app's existing one for
  that quantity.

### Interaction designer

Applies [DESIGN.md](../apps/preview/DESIGN.md), the [UI text
rules](../AGENTS.md#ui-text), and the [ramp legibility
constraint](pilots.md#cross-cutting-constraints).

- **Asks:** Does the change reuse the existing pattern for its job, keep one
  visual hierarchy per view, and hold across the [four
  themes](decisions/0003-four-map-themes.md), phone to desktop, metric and
  imperial? Do greyscale and deuteranopia screenshots (Chromium
  `Emulation.setEmulatedVisionDeficiency`), keyboard focus, screen-reader
  labels, and reduced motion hold?
- **Blocks:** a one-off component, token, or gesture where one exists; text a
  glyph, colour, or position could carry; lost contrast, 44 px hit area, or
  shape redundancy; no changed-screens set.

### TypeScript engineer

- **Asks:** Are units, absence, and errors typed at the boundary? Who owns
  each piece of state? Do cancellation, races, UTC and daylight-saving
  instants, and untrusted input (URL, QR, pack, station data) hold? Does a
  test fail without each `fix`?
- **Blocks:** casts or `any` across a boundary; a `fix` on a Gate 0–1 surface
  without a regression test; duplicated ownership; new infrastructure without
  a [decision record](decisions/README.md); unreached code left behind.

### Platform architect

Cloudflare Workers, R2, GitHub Actions, RunsOn, `av-clock`, `av-wrf`,
`av-stations`; owns dollars and security posture.

- **Asks:** What does it cost per request, build, and month (R2 operations and
  egress, Worker CPU, runner minutes)? Which deploy order is safe, and how does
  it roll back? Does every repository keep working in either merge order
  ([cross-repo work](issues.md#workflow))? Do cycles still arrive, retry, and
  publish on time, and do crons overlap?
- **Blocks:** an unmeasured cost increase; a deploy with no rollback; a
  cross-repo contract change without dual-read; widened secrets, permissions,
  CSP, CORS, origins, or rate limits; an unpinned supply-chain input.

### Field reliability

A mid-range phone on 1-bar cellular, offline, on battery; owns bytes and
first paint.

- **Asks:** What does it add to first paint, bundle, main-thread time, and
  request count ([benchmark commands](preview-performance.md#benchmark-commands))?
  Does every Gate 0–1 request time out and fall back to resident data, shown
  by the smokes or a Playwright `context.setOffline` and delayed `page.route`
  run?
- **Blocks:** a [bundle cap](preview-performance.md#bundle-caps) or [serving
  budget](serving-budgets.md) moved outside its owner's process; a Gate 0–1
  request with no timeout; an offline state that claims completeness it lacks.

## Routing

The Steward joins every reviewed change. Add each lens whose condition the
change meets.

| Lens | Add when the change |
|---|---|
| Pilot panel | alters what a pilot sees or does on any surface |
| Interaction designer | adds or alters a component, layout, token, copy, or gesture |
| Forecaster | moves a forecast value, rating, hazard, or derivation, or how one is displayed |
| TypeScript engineer | changes logic, state, types, or a contract |
| Platform architect | touches an API, storage, CI, deploy, security, batch builds, a dependency, `av-clock`, `av-stations`, or `av-wrf` |
| Field reliability | adds bytes, requests, or main-thread work to the app, or touches offline packs or a format the app reads |

A rule change in `AGENTS.md`, this file, or `pilots.md` (including a seam's
roles) is an [owner decision](#owner-decisions). Typos and wording in docs and
comments need no review.

## Stages

1. **Intent.** The author writes these lines before planning (one at Small):
   role, seam, or operator or contributor need served; problem with evidence;
   observable result; what the change removes or replaces; `Extends: <existing
   component, term, and pattern>` or `New: <why none fits>`; and `Direction:
   owner-directed`, `one defensible answer`, or `options`. Direction is
   `options` when the change alters what a pilot sees first, a default, or a
   calibration and two answers are defensible: bring two or three options with
   renders or numbers to the owner before building. Infer the rest from the
   request. The lines go in the issue's `## Problem` and the pull request's
   `## Intent`.
2. **Plan review.** A plan, written in the issue or umbrella issue, is
   required when the change spans repositories; changes a forecast method,
   rating, or hazard calibration, an API, URLs, or the pack format; adds or
   removes a route or view; adds a dependency or infrastructure; needs more
   than one pull request; or moves state ownership or a boundary between
   packages. These are the plan triggers. The Steward blocks here on fit with
   the whole app and the roadmap. Multi-PR work gets one umbrella plan; each pull request keeps
   `main` shippable and cites the umbrella intent.
3. **Change review.** Run the repository's verify command (`pnpm verify` here)
   and attach what the routed lenses need: the `pnpm preview:screens` diffs as
   the changed-screens set, plus `/launches/<slug>` captured with Playwright at
   `narrow` and `short` when touched; the structural comparisons in [tests and
   builds](development.md#tests-and-builds) for unchanged behaviour;
   before/after numbers for science or performance; `pnpm smoke:resume` and
   `pnpm smoke:packs` when offline packs, resume, or a Gate 0–1 request
   changes; and greyscale and deuteranopia screenshots when a colour or status
   marker changes.
4. **Balance.** The Steward lens rereads the intent beside the final diff:
   does it reach the impact and fit the next step, and does it hold with
   missing data, offline, imperial units, night, and a stale cycle? It records
   `Balance: pass`, `Balance: pass, trade-off: <one line>`, or
   `Balance: stop, <owner decision>`.

### Redesign

A rework of a view or the whole interface runs under one `needs:design`
umbrella issue. These steps settle direction; stage 2 then reviews build
order with one reviewer, and each pull request is Small or Standard by its
diff:

1. Inventory every job the view serves, mapped to role, gate, and seam. The
   inventory is the finish line.
2. Render two or three alternatives per key view at phone and desktop sizes;
   attach them to the umbrella issue.
3. Three reviewers (Pilot panel, Interaction designer, Forecaster) each
   compare all renders side by side; the panel counts taps and reading steps
   per gate task.
4. The owner picks the direction, and `needs:design` comes off.
5. Build in order: tokens and `DESIGN.md`, shared components, then views. A
   second path behind a flag is allowed until every inventoried job has a
   home and the owner has had pilots fly with the new build.

## Conflicts

Security, privacy, and licence attribution are hard constraints. Otherwise the
higher priority wins:

1. Pilot safety: unknown or unsafe never reads as fine; contrast, hit area,
   and shape redundancy count here. A warning that fires on most flyable days
   fails safety; the Forecaster owns its calibration.
2. Forecast truth.
3. Gate 0–1 answer on a mid-range phone at 1-bar or offline.
4. Code simplicity.
5. Cost below the owner-decision threshold.
6. Visual polish.

## Owner decisions

Ask the owner for: product direction or scope changes; removing a
user-visible feature; repository, GitHub, DNS, or Cloudflare settings;
secrets and accounts; a new paid service or a measured cost increase above
$5 a month; irreversible production or data changes; the rule changes routed
above; a change whose Direction line is `options`, that trades one pilot role
against another, or on which lenses split over direction; and conflicts the order does not settle. Batch the questions in one
message with a recommended option each, keep doing reversible work, and demote
blocked issues as in [issues](issues.md#workflow). Everything else proceeds to
a ready pull request; merging follows the owner's standing instruction for
that work.

When a defect reaches pilots, add the question that would have caught it to
the lens that owns it.
