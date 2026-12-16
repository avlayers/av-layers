# Review lenses

Every plan and pull request in `av-layers`, `av-wrf`, `av-clock`, and
`av-stations` is reviewed through the lenses its change touches, in bounded
rounds, with evidence. [Pilot workflows](pilots.md) owns the users; this file
owns the reviewers, routing, stages, and conflict order.

## Running a lens

- Run each routed lens as a separate reviewer with fresh context: the intent,
  the plan or diff, its own lens section, the docs that section links, and any
  rebuttal addressed to it. With subagents, the author never plays a lens or
  the Steward. Without them, run lenses one at a time, write each lens's
  findings before reading the next, and mark the pull request `self-run`.
- A finding names its lens, severity, location (`file:line` or screen), and
  fix: `block` (on the lens's block list), `fix` (a concrete defect), or `note`
  (optional).
- Every verdict lists what the lens checked (scenarios, commands, `file:line`,
  screenshots, numbers) and its single riskiest point. A clean verdict without
  that list is void. A check the lens could not run is `unverified`; on a
  Gate 0–1 surface or a safety state it counts as `fix` until run or accepted
  as an open risk in the Steward's balance verdict.
- A round reruns the lenses that raised `block` or `fix`, any lens whose area
  the fixes touched, and the Steward. The loop ends when a round returns only
  notes.
- Each finding is fixed or rebutted once with evidence; the lens decides. Plan
  review stops at 2 rounds and change review at 3. The Steward rules on what
  is still open under the [conflict order](#conflicts) and records the
  trade-off, including any block it overrides. The owner sees only
  [owner decisions](#owner-decisions) and `Balance: stop`.

## Lenses

A Gate 0–1 surface is `/launches/<slug>`, `PointCard`, the map launch pins,
and the first screen a shared link opens.

### Steward

The owner's proxy. It checks the intent in its first round and reviews every
round of stages 2–4 for every routed change.

- **Asks:** Does the change reach the impact it was opened for, for the named
  role or need? Is it the smallest change that does? Does it fit the whole app
  and make the next step in [the roadmap](roadmap.md) or the umbrella plan
  easier?
- **Blocks:** missing intent; scope beyond the intent; cost moved elsewhere
  (code, bytes, pilot attention, cloud spend); new surface with no current
  caller; a second way to do an existing job outside a
  [redesign](#redesign) migration.

### Pilot panel

One reviewer walks role 6, then every role the touched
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

An operational soaring meteorologist; owns hazard and rating calibration.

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
  or badge computed over a missing input.

### Interaction designer

Applies [DESIGN.md](../apps/preview/DESIGN.md), the [UI text
rules](../AGENTS.md#ui-text), and the [ramp legibility
constraint](pilots.md#cross-cutting-constraints).

- **Asks:** Does the change reuse the existing pattern for its job, keep one
  visual hierarchy per view, and hold across the [four
  themes](decisions/0003-four-map-themes.md), phone to desktop, metric and
  imperial? Check greyscale and deuteranopia screenshots (Chromium
  `Emulation.setEmulatedVisionDeficiency`), keyboard focus, screen-reader
  labels, and reduced motion.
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
  Does every Gate 0–1 request time out and fall back to resident data? Run
  `pnpm smoke:resume` and `pnpm smoke:packs`; test stalls with Playwright
  `context.setOffline` and a delayed `page.route`.
- **Blocks:** a [bundle cap](preview-performance.md#bundle-caps) or [serving
  budget](serving-budgets.md) moved outside its owner's process; a Gate 0–1
  request with no timeout; an offline state that claims completeness it lacks.

## Routing

Add the lenses of every row the change matches; the Steward joins every routed
change.

| Change touches | Add |
|---|---|
| UI, copy, interaction, a user-facing feature | Pilot panel, Interaction designer, TypeScript engineer, Field reliability; Forecaster when a displayed value, unit, rating, or hazard changes |
| Forecast values, `Stars`, hazards, derivations | Forecaster, Pilot panel, TypeScript engineer |
| API, storage, CI, deploy, security, `av-clock`, `av-stations`, `av-wrf` | Platform architect, TypeScript engineer; Field reliability when it serves the app |
| Batch builds, formats, offline packs | Platform architect, Field reliability; Forecaster when values move |
| Refactor or architecture | TypeScript engineer and the lenses of every surface it reaches |
| Performance | Field reliability, TypeScript engineer; Forecaster when output moves |
| Dependency bump | Platform architect; TypeScript engineer and Field reliability for a major or runtime bump |
| A rule in `AGENTS.md`, this file, or `pilots.md` (including a seam's roles) | an [owner decision](#owner-decisions) after review |
| `issues.md`, templates | none beyond the Steward |
| Typos or wording in docs and comments | no review |

A **small change** (one source file plus its tests, under 50 changed lines, no
forecast value, hazard, colour, or state meaning changed, and no plan trigger,
dependency, or rule row) skips plan review and gets the Steward and its
closest lens (role 6 alone for a Gate 0–1 surface) for one round, after which
the Steward rules. Intent and balance take one line each.

## Stages

1. **Intent.** The author writes four lines before planning: role, seam, or
   operator or contributor need served; problem with evidence; observable
   result; and what the change removes or replaces. Infer them from the
   request; ask the owner only when the role or result cannot be inferred.
   They go in the issue's `## Problem` and the pull request's `## Intent`.
2. **Plan review.** A plan is required when the change touches two or more
   packages or repositories; changes forecast values, an API, URLs, or the
   pack format; adds or removes a route, view region, or control; adds a
   dependency or infrastructure; needs more than one pull request; or exceeds
   about 300 lines. The Steward blocks here on fit with the whole app and the
   roadmap. Multi-PR work gets one umbrella plan; each pull request keeps
   `main` shippable and cites the umbrella intent.
3. **Change review.** Run the repository's verify command (`pnpm verify` here)
   and attach what the routed lenses need: the `pnpm preview:screens` diffs as
   the changed-screens set, plus `/launches/<slug>` captured with Playwright at
   `narrow` and `short` when touched; the structural comparisons in [tests and
   builds](development.md#tests-and-builds) for unchanged behaviour; and
   before/after numbers for science or performance.
4. **Balance.** The Steward rereads the intent beside the final diff: does it
   reach the impact and fit the next step, and does it hold with missing data,
   offline, imperial units, night, and a stale cycle? It records
   `Balance: pass`, `Balance: pass, trade-off: <one line>`, or
   `Balance: stop, <owner decision>`.

### Redesign

A rework of a view or the whole interface runs under one `needs:design`
umbrella issue and adds steps before stage 2:

1. Inventory every job the view serves, mapped to role, gate, and seam. The
   inventory is the finish line.
2. Render two or three alternatives per key view at phone and desktop sizes;
   attach them to the umbrella issue.
3. The Pilot panel counts taps and reading steps per gate task on each render.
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
above; and conflicts the order does not settle. Batch the questions in one
message with a recommended option each, keep doing reversible work, and demote
blocked issues as in [issues](issues.md#workflow). Everything else proceeds to
a ready pull request; merging follows the owner's standing instruction for
that work.

When a defect reaches pilots, add the question that would have caught it to
the lens that owns it.
