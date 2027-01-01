# Nested complexity

Keep the reachable surface small. Nest detail behind it. Shake off anything no
current caller, reader, or check reaches. YAGNI, KISS, and DRY are that cut:
build the present need, keep it plain, and give each fact one owner. Fast
execution and low compute cost are a priority on that same surface: move fewer
bytes, use less CPU, and hold less memory. Apply this to code, types, docs,
tests, commands, comments, config, and UI.

- Start from the nearest README and public types when entering an unfamiliar
  package. [Architecture](docs/architecture.md) owns the workspace map.
- Keep entry points small. State purpose, inputs, outputs, and ownership.
  Keep helpers private.
- Keep required units, absence, errors, and lifecycle at the boundary. Put
  algorithms, provenance, and troubleshooting one layer in.
- Give each fact one owner. Generate signatures from code. Link to that owner
  from the next doc, comment, or module.
- Name constants with units in the owning package. Share them across
  callers. Cite the source or rationale for non-obvious values.
- Extract around a distinct responsibility that reduces what the caller must
  hold. Prefer a direct call when a new file would only forward.
- Keep one decision in view: one function, one paragraph, one screen region.
  Split when a reader would otherwise track two jobs.
- Spend work only on what a current caller needs. Bound time, memory,
  concurrency, and bytes with the [build budgets](apps/batch/src/capacity.ts)
  and [serving budgets](docs/serving-budgets.md). A path that keeps the forecast
  result and does less work replaces the heavier one. Raise a limit only with
  a measurement.
- The [configured models](docs/reference.md#configured-models) and
  [scalar quantities](docs/reference.md#scalar-quantities-and-units) are the
  implemented scope. A new model or product waits for a real caller and follows
  [extensions](docs/extensions.md).
- Use a maintained library or the platform for generic infrastructure (caches,
  retries, queues, HTTP, storage clients). New in-repo infrastructure needs a
  [decision record](docs/decisions/README.md) naming the library it beats.
- Remove unreachable code, exports, docs, and comments in the change that
  leaves them unreached. A comment records an obligation the code cannot state.
- Preserve public contracts and forecast behavior during structural edits.
  Validate with the [root checks](README.md#development-checks).

## Frontend conventions

Use ordinary TypeScript and Preact patterns in both clients. Follow
[the web examples](apps/web/README.md#write-a-view) for v2.

- Keep control top down. The app wires services and lifetimes. A feature
  owns its transitions. A parent passes values and named callbacks down.
  A child reports what happened. It never finds another view in the DOM,
  clicks a sibling, or drives a parent through a shared flag.
- Give each fact one owner. Keep a widget's state and handlers together.
  Lift shared state to the nearest common owner. Derive display values
  during render. Avoid copying state between files or syncing it with effects.
  A connector may read the shared model. Give leaves the smallest read-only
  props they need. Keep writers out of view props and public read APIs.
- Put a shared transition in one typed domain action. Have each input call
  it. Keep validation and related writes together. Cancel or undo only the
  edit that input owns.
- Keep render pure. Use effects for external systems, with cleanup for
  listeners, requests and timers. Ignore late results for old selections.
  Test cancellation and out-of-order completion at the user boundary.
- Start with native controls, browser APIs, existing components and
  maintained libraries. Preserve focus, keyboard behavior and semantics.
  Reserve shared commands for actions with multiple entry points or lazy loading.
- Prefer types, standard ESLint rules and maintained plugins. A custom rule
  needs a recurring project-specific failure, examples of valid and invalid
  code, and a reason existing checks cannot catch it. Test the behavior
  directly when possible. Keep style preferences in the formatter.
  Check copy in the rendered control at phone and desktop widths, including
  long names and units. Count lines, clipping and hidden actions in the UI.
  Source word counts can change when the same label moves into a variable.
- During review trace one action from input to the owner and back to the
  rendered result. Verify the keyboard, pointer and link agree. Exercise
  a stale completion after the user switched or closed the view.

## Parallel work and merging

- Follow the [issue workflow](docs/issues.md#workflow). Claim only unassigned
  `ready:llm` issues with no linked PR. Name exactly what must wait for each
  dependency and keep independent work moving.
- Branch from current `main` in a separate worktree. Use a short
  [stack](docs/issues.md#parallel-work-in-av-layers) only when a change needs
  code from an open PR. Check and review each layer against its own base.
- When authorized to merge, put reviewed work in the
  [merge queue](docs/development.md#merge-queue). Keep release holds out of
  the queue. Follow the PR through merge, fix any failure and requeue it.
  Never bypass checks or jump the queue.

## Pilot workflows

[Pilot workflows](docs/pilots.md) owns who the app serves and what they need:
the pilot roles with their drives and devices, five decision gates,
cross-cutting constraints, and review seams. Judge every user-facing change
and issue spec against them:

- Scope covers foot-launched and winch-towed paragliding and hang gliding.
  Nobody signs in; a pilot's state follows them across devices, to other
  people, and offline.
- Gate 0–1 questions answer in one glance. Deeper tools stay out of the way
  until needed. Place, time, model, and units hold wherever the pilot goes.

## Review

[Review lenses](docs/review.md) owns how every plan and pull request here and
in the sibling repositories is reviewed: depth by risk, lenses, routing,
stages, conflict order, and owner decisions.

## UI text

Pilots glance at AV Layers; they do not read it. Show information visually
first. Any visible string left is a label, a value, or a unit. Write it like a
cockpit instrument and cut anything that sounds like an AI explaining itself.
This applies to every surface: map, legends, hover cards, the point card, the
Windgram, the route planner, toasts, tooltips and titles.

- **Show it; do not say it.** Represent state with colour,
  icons, glyphs, arrows, position and size. Use words only when no visual form
  can carry the meaning. A text line such as `Headwind leg 2` is wrong: colour
  or arrow the leg instead.
- **No disclaimers.** Never write "not a flight plan," "guidance only,"
  "not for navigation," "check official briefings," "agreement is not
  accuracy," "model estimate," or any other hedge. Pilots know what a forecast
  is. `pnpm lint` rejects the common patterns.
- **No "X, not Y" and no stacked caveats.** Say what a thing is in the fewest
  words that hold its meaning: `Still air, 25 km/h`.
- **Labels over sentences.** A label is one to three words. A note or toast is
  one short line with no trailing period. Prefer a number and unit to a word.
- **Delete before rewording.** If the title, colour or unit already says it,
  drop the line. Detail a pilot truly needs goes behind `ⓘ` or the key, still
  terse.
- **No internals.** Keep algorithm names, build and layer ids, and
  native/inferred/interpolated jargon out of visible text.
- Licence-required attribution (map data, ParaglidingEarth) stays.

## Documentation

Write terse, plain prose for an experienced engineer. Every sentence must earn
its space.

- **Be terse.** Open with one sentence on what the module does and a short
  command or code example. Cut throat-clearing, restatements, and filler.
- **State what code does positively; ban "X, not Y" contrasts.** Write "Grid
  geometry comes from `planRefinement`"—never "from the shared planner, not
  from model-specific configuration." State a negative only when callers would
  reasonably expect a side effect.
- **Cut defensive disclaimers.** Do not append "Planning does not allocate
  fields," "Support is not coverage," or "Estimates are not evidence." Name
  functions and types clearly instead of disclaiming what they do not do.
- **Leave schemas and standard specs in code.** Do not explain how GeoJSON,
  HTTP, or GRIB work, and do not recite validator bounds (`max(16)`, `max(256)`,
  regexes) in prose. Link to the schema or config file.
- **Use concrete names over invented jargon.** Use the actual symbol, file, or
  unit (`1 km Lambert grid`, `halo cells`, `land mask`) instead of abstract
  labels (`admitted coverage identity`, `computational support`, `ownership`).
