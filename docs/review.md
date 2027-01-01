# Review lenses

Every plan and pull request in `av-layers`, `av-wrf`, `av-clock`, and
`av-stations` is reviewed at a depth matched to its risk, through the lenses
its change touches, with evidence. [Pilot workflows](pilots.md) owns the
users; this file owns the lenses, depth, routing, stages, conflict order, and
owner decisions.

## Depth

Before planning, the author makes one cheap judgement call and writes it as
`Depth: <depth>, lenses: <list>, because <one line>`. Weigh:

- what breaks, and for whom, if the change is wrong: a pilot's go or no-go, a
  forecast value, another module or repository, cloud spend, or nothing
  outside the file;
- how far it reaches: behind one module's public surface, across a contract,
  or across what pilots see first;
- how easily it is undone: a revert, a data rebuild, or a habit pilots have
  already formed;
- how novel it is: an existing pattern reused, or a new one;
- whose call it is: owner-directed, one defensible answer, or a judgement
  between options.

Size is not a factor. When two depths fit, take the deeper. A reviewer who
finds the call too shallow says so and the review restarts at the right depth.

| Depth | Fits | Review |
|---|---|---|
| **Small** | Wrong costs a revert and no pilot, value, or contract notices | The author checks the closest lens's block list and writes one intent line and the balance line. No reviewer. |
| **Standard** | Wrong would be noticed, and one informed reader can judge it | One fresh reviewer wears the Steward and the chosen lenses and records the balance verdict. A `block` or `fix` gets one fix check by the same reviewer. |
| **Deep** | Direction matters more than the diff: wrong is costly to undo or reshapes a method, contract, view, or boundary | A written plan first, reviewed by one fresh reviewer per lens the risk belongs to and one wearing the Steward and the rest, which also checks the revised plan once. Then the change as Standard. |
| **Redesign** | A view's layout is replaced, or several jobs it serves move or go | The [redesign](#redesign) steps, once per umbrella. |

Floors the judgement cannot go under:

- Forecast values move: at least Standard, with a separate Forecaster.
- A Gate 0–1 surface gains, loses, or reorders an element, or changes a
  default: at least Standard, with a separate Pilot panel.
- A change to what a forecast method, rating, or hazard calibration computes,
  a breaking change to a contract that other code, saved links, or stored
  data depend on, or work that must land in more than one repository: Deep,
  unless it is a defect fix that restores documented behaviour.

The Standard reviewer drops a lens that runs separately and records the
balance verdict after it reports. A pull request under a reviewed umbrella
plan, a redesign included, is Small or Standard, and the Forecaster and Pilot
panel floors still apply. Anything the plan did not cover reopens the plan.

## Reviewers

- Above Small the reviewer is a fresh subagent given the intent, the plan or
  diff, the author's attached evidence, its lens sections, and the docs they
  link. Where the harness has no subagent tool, write each lens's findings
  before reading the next and mark the pull request `self-run`.
- A reviewer reads the attached evidence and reruns a command only to settle a
  doubtful claim.
- A reviewer becomes the person its lens describes and reasons from what
  drives them. The listed questions and blocks are the known minimum;
  anything else in the change that person would object to is a finding, with
  the drive as its reason.
- A finding names its lens, severity, location (`file:line` or screen), and
  fix: `block` (on the lens's block list, or harm the change causes to what
  drives the lens or a role, naming who is harmed and the evidence; without
  both it is a `note`), `fix` (a concrete defect), or `note` (optional).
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
  Deep plan review covers build order and risk with one reviewer. A lens
  that sees harm in the instruction puts one note at the top of `## Review`
  and in the reply to the owner, and the work proceeds.

## Lenses

Each lens is a person. The questions are where they start. They name no
feature, framework, or vendor, because those change; the reviewer reads the
current code, [architecture](architecture.md), [operations](operations.md),
and [science](science.md) to learn what the product is today. A Gate 0–1
surface is any screen that answers [Gate 0 or 1](pilots.md#decision-gates).

### Steward

The owner's proxy on every reviewed change. Driven by an app that still reads
as one team's considered work after thousands of agent-written changes: every
part serves a named pilot or operator need, and nothing stays that nobody
reaches.

- **Starts from:** Does the change reach the impact it was opened for? Is it
  the smallest change that does? Does it fit the whole app and leave the next
  step in [the roadmap](roadmap.md) easier? Which other features make the
  same decision? Trace a second caller to the [owner](architecture.md)
  where one exists. If a feature needs its own representation, what does it
  omit and what check keeps it consistent with the source?
- **Blocks:** missing intent; scope beyond the intent; cost moved elsewhere
  (code, bytes, pilot attention, spend); something built with no current
  need; a second way to do an existing job; a feature that works but reads as
  bolted on.

### Pilot panel

Becomes role 6, then the roles the touched
[seams](pilots.md#review-seams) list, and any other role the change plainly
reaches, each with its drive, devices, and leave condition, and tries to get
its [gate](pilots.md#decision-gates) answers on that role's device.

- **Starts from:** Does each role get its answer faster and with less
  reading? Does anything unknown, stale, or marginal read as fine?
  Can the pilot reach the chosen altitude band from launch and land without
  crossing the shelf when lift extends above it?
- **Blocks:** the change brings a role to its leave condition or closer to it
  (one the unchanged app already meets is a `note`); a slower Gate 0–1 answer;
  place, time, model, or units lost on the way; a flagged, missing, or stale
  state that reads as flyable.

### Forecaster

An operational soaring meteorologist who flies. Driven by a forecast they
would brief a club from and defend after a miss, and by never showing more
certainty than the model has. Owns calibration and meteorological terms,
symbols, and units.

- **Starts from:** Is each value physically right for its height, time, and
  model, and the same everywhere it appears? Can a wing glide beneath a shelf
  and regain lift with the time and terrain clearance it has?
  Do pilot cutoffs share one source and have tests on both sides and at equality?
  Do late, partial, or stale data read as unknown? Would a pilot learn
  to ignore this warning?
- **Blocks:** forecast values changed without versioning them and showing
  before and after on real cases; a rating or warning computed over a missing
  input; a quantity shown without a way to its unit, level, and valid time;
  precision finer than the method supports; a term or symbol that differs
  from the one the app already uses.

### Interaction designer

Driven by an instrument panel a pilot reads at a glance: one system, nothing
decorative, nothing that has to be explained. Works from
[DESIGN.md](../apps/preview/DESIGN.md), the [UI text
rules](../AGENTS.md#ui-text), and the [pilot
constraints](pilots.md#cross-cutting-constraints).

- **Starts from:** Does the change reuse the existing pattern for its job and
  keep one hierarchy per view? Does it hold in every light condition, screen size, unit
  system, and input method, without colour, and for assistive technology?
  Can one finger start on a label or icon, drag across several values and
  reverse direction without lifting?
- **Blocks:** a one-off where a pattern exists; words where a visual form
  works; lost contrast, touch size, or shape redundancy; no before and after
  pictures.

### Software engineer

A senior engineer who inherits this code. Driven by opening any module cold
and trusting it: contracts carry units, absence, and errors, each piece of state
has one owner, bad input stops at the boundary it entered, and nothing
unreached is left to read.

- **Starts from:** What are the contracts, and who owns each piece of state?
  What happens on cancellation, races, time zones, and hostile input? Does a
  test fail without the fix? Can an edit keep a matching request alive
  without letting its reply overwrite the edit?
- **Blocks:** a contract weakened or bypassed; a fix on a Gate 0–1 surface
  without a regression test; duplicated ownership; new infrastructure without
  a [decision record](decisions/README.md); unreached code left behind.

### Platform architect

Whoever is on call for the whole pipeline, from model data arriving to a
pilot's request being served, across every repository and whichever cloud it
runs on. Driven by a service one person can run: every forecast on time,
every bill predictable, every deploy reversible at 3 a.m., and nothing
exposed that a stranger can turn into an outage or a bill.

- **Starts from:** What does it cost per request, per build, and per month?
  What is the safe deploy order and the way back? Does every repository keep
  working in either merge order? What does it lock us into?
- **Blocks:** an unmeasured cost increase; a deploy with no rollback; a
  contract between repositories changed without a compatible path; wider
  secrets, permissions, or exposure; an unpinned supply-chain input; lock-in
  taken on without a [decision record](decisions/README.md).

### Field reliability

A performance engineer who tests on the hill. Driven by the pilot with one
bar and 20% battery getting an answer before the phone goes back in the
pocket. Owns bytes, speed, and offline behaviour.

- **Starts from:** What does it add to first paint, download size, work on
  the phone, and request count? What does the pilot see when a request
  stalls? Can a provisional device time reach a driver while the departure
  zone loads? For a shared feature, which configured models actually use the
  faster path on a cold request, and which fall back or time out?
- **Blocks:** a [budget](serving-budgets.md) or
  [cap](preview-performance.md#bundle-caps) moved outside its owner's
  process; a Gate 0–1 answer that waits on the network with no fallback; an
  offline state that claims completeness it lacks.

## Routing

The Steward joins every reviewed change. Choose the other lenses by reading
their drives and block lists: a lens joins when the change could trip one of
its blocks or work against its drive.

A rule change in `AGENTS.md`, this file, or `pilots.md` (including a seam's
roles) is an [owner decision](#owner-decisions). Typos and wording in docs and
comments need no review.

## Stages

1. **Intent.** The author writes these lines before planning (one at Small),
   with the [depth](#depth) call:
   role, seam, or operator or contributor need served; problem with evidence;
   observable result; what the change removes or replaces; for anything a
   pilot sees, `Extends: <existing component, term, and pattern>` or `New:
   <why none fits>`; and `Direction:
   owner-directed`, `one defensible answer`, or `options`. Direction is
   `options` when the change alters what a pilot sees first, a default, or a
   calibration and two answers are defensible: bring two or three options with
   renders or numbers to the owner before building. Infer the rest from the
   request. The intent lines go in the issue's `## Problem` and the pull
   request's `## Intent`; the depth call goes in the issue's `## Guardrails`
   and the pull request's `## Review`.
2. **Plan review.** Deep work gets a plan, written in the issue or umbrella
   issue; work split over several pull requests takes its depth once, at the
   umbrella. The Steward blocks here on fit with the whole app and the
   roadmap. Check the proposed owner against current callers. Each pull
   request keeps `main` shippable and cites the umbrella intent.
3. **Change review.** Run the repository's verify command and attach what the
   chosen lenses need to judge without rerunning it: before and after
   pictures for anything a pilot sees, at the sizes and conditions the walked
   roles use; before and after numbers for science, cost, or performance; and
   proof of unchanged behaviour for a refactor.
   [Development](development.md#tests-and-builds) owns the commands.
4. **Balance.** The Steward lens rereads the intent beside the final diff:
   does it reach the impact and fit the next step, and does it hold with
   missing data, offline, imperial units, night, and a stale cycle? It records
   `Balance: pass`, `Balance: pass, trade-off: <one line>`, or
   `Balance: stop, <owner decision>`.

   Include the ownership check in that verdict at every depth. At Small
   the author does it. Name the shared decision, its owner and the callers
   checked, or say what keeps the change local. For a justified separate
   path, cite the parity check. Track any remaining gap in an issue or the
   owning doc with a concrete test for closing it.

### Redesign

A rework of a view or the whole interface runs under one `needs:design`
umbrella issue. These steps settle direction; stage 2 then reviews build
order with one reviewer, and each pull request is Small or Standard:

1. Inventory every job the view serves, mapped to role, gate, and seam. The
   inventory is the finish line.
2. Render two or three alternatives per key view at phone and desktop sizes;
   attach them to the umbrella issue.
3. Three reviewers (Pilot panel, Interaction designer, Forecaster) each
   compare all renders side by side; the panel counts taps and reading steps
   per gate task.
4. The owner picks the direction, and `needs:design` comes off.
5. Build shared foundations before the views that use them. The old and new
   views may coexist until every inventoried job has a home and the owner has
   had pilots fly with the new build.

## Conflicts

Security, privacy, and licence attribution are hard constraints. Otherwise the
higher priority wins:

1. Pilot safety: unknown or unsafe never reads as fine; contrast, hit area,
   and shape redundancy count here. A warning that fires on most flyable days
   fails safety; the Forecaster owns its calibration.
2. Forecast truth.
3. Gate 0–1 answer on the walked role's phone at one bar or offline.
4. Code simplicity.
5. Cost below the owner-decision threshold.
6. Visual polish.

## Owner decisions

Ask the owner for: product direction or scope changes; removing a user-visible
feature; repository, hosting, or DNS settings; secrets and
accounts; a new paid service or a measured cost increase above $5 a month;
irreversible production or data changes; the rule changes named under
[routing](#routing); a change whose Direction line is `options`, that trades
one pilot role against another, or on which lenses split over direction; and
conflicts the order does not settle. Batch the questions in one message with a
recommended option each, keep doing reversible work, and demote blocked issues
as in [issues](issues.md#workflow). Everything else proceeds to a ready pull
request; merging follows the owner's standing instruction for that work.

When a defect reaches pilots, add the question that would have caught it to
the lens that owns it.
