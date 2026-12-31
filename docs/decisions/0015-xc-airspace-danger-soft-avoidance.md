# 0015: Soft-avoid OpenAIP `danger` airspace in XC task suggestions

**Status:** accepted, 2026-12-28

## Context

OpenAIP tiles encode five area kinds (`ctl`, `nogo`, `notice`, `radio`, `danger`). Before this change, `decodeAirspaceMvtTile` decoded `nogo`, `ctl`, and surface non-MATZ `notice` gliding carve-outs, dropped `danger`, and checked `nogo`/`ctl` only at discrete 250–500 m sample points along integrated legs.

- `k === 'danger'` covers military training routes and ranges (`MTR`, `MRT`, `MTA`), danger/alert/warning areas (`D`, `A`, `W`, e.g. `NZD*`), and non-free-flight aerial sporting/parachuting zones. Many are conditional by NOTAM or schedule, so hard-blocking `danger` eliminates flyable sites and corridors when inactive, while dropping `danger` routes pilots through active areas without warning.
- `k === 'notice'` includes published free-flight and gliding carve-out sectors inside controlled zones (such as `NZG755` inside `NZA756`, Queenstown CTR). Military Aerodrome Traffic Zones (`MATZ`) also arrive as `notice` and are already excluded from carve-outs via `n` and `s` tag matching (#1587).
- Discrete point sampling along legs can graze corners of hard-blocked `nogo` and `ctl` polygons between sample points.

## Decision

- Retain `k === 'danger'` polygons as a distinct `danger` kind in `decodeAirspaceMvtTile` and query vertical overlap `[floor, ceil]` against local `groundM` via `touchesDanger`, at a point or along a leg from `traceLeg`.
- Never hard-block `danger` in `maxAltitudeM`, the reach solver, or the legs of a task. Integrate legs across `danger` zones, accumulate `dangerDistM`, and apply a soft ranking penalty to tasks and turnpoint buckets so clear corridors outrank equivalent `danger`-crossing routes while `danger`-crossing routes remain available when no clear corridor exists.
- Expose an optional `dangerAirspace?: boolean` flag on `SuggestedXcRoute` and `routeEstimateResponseSchema`, emitted only when `true`, and render a terse `Danger` badge with warning glyph on affected suggested route buttons.
- Keep non-MATZ surface `notice` / gliding carve-outs (`NZG*`/`GLD`) active inside controlled zones up to their published ceiling; MATZ exclusion stays enforced via `n` and `s` tags (#1587).
- The pilot can request `controlled=include` for one estimate with complete airspace coverage. Relax only `ctl` floors and surface limits. Echo the option on the estimate, keep caches separate and show `Check clearance` on every resulting task, including shared links (#1810).
- Enforce exact leg-polygon intersection (`traceLeg`) against hard-blocked `nogo` and `ctl` polygons across tile and antimeridian boundaries, clipping against qualifying `free` carve-outs along each sub-segment so carve-out corridors stay open while un-carved corners are rejected.

## Consequences

- Clear corridors win over equal-distance `danger`-crossing corridors; sites surrounded by `danger` airspace still return suggestions carrying a visible `Danger` badge.
- Straight legs cannot graze `nogo` corners between sample points. Default searches also enforce un-carved `ctl` corners.
- `dangerAirspace` is strictly optional on the `/route-estimate` JSON schema for backwards-compatible wire rollout, and `AIRSPACE_RULE_VERSION` bumps to invalidate prior cached estimates. A change to the ground the rules measure from, not to the rules (#1987), raises only `route-estimate-v…`, which already keys every estimate.
- `@av/xc` keeps its own tile reader; the client and `@av/feed` use `@mapbox/vector-tile`. The library would add 23 kB to the API Worker, more than its cap leaves, to save under 1 ms on the 8 to 16 tiles of a route estimate. On the 50 densest tiles of `airspace-2026-12-31-29`, with the same rules and index, it takes 0.40 ms of CPU a tile against 0.44 ms. Of 1,731 truncated tiles it accepts 7, and the reader of `@av/xc` 1.
- Each leg is traced once per search, as far as any flight along it gets, against the existing 16×16 CSR spatial bins and the bounding boxes of polygons and their edges. Its sub-steps read the stretches found. At the top of the lift a sub-step repeats the last one until an edge of airspace, the next hour, the end of the day or the goal.

## Revisit when

- Live NOTAM or AUP/UUP schedule activation feeds become available per airspace volume, allowing active `danger` zones to be promoted to hard `nogo` and inactive ones cleared.
- OpenAIP publishes structured permanent-versus-conditional activation metadata for `notice` gliding sectors that supersedes name-based `MATZ` filtering.
