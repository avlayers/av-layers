# 0015: Soft-avoid OpenAIP `danger` airspace in XC task suggestions

**Status:** accepted, 2026-12-28

## Context

OpenAIP tiles encode five area kinds (`ctl`, `nogo`, `notice`, `radio`, `danger`) in [airspace-format.ts](../../apps/preview/src/features/airspace/airspace-format.ts). Before this change, [airspace.ts](../../packages/xc/src/airspace.ts) decoded `nogo`, `ctl`, and surface non-MATZ `notice` gliding carve-outs, dropped `danger`, and checked `nogo`/`ctl` only at discrete 250–500 m sample points along integrated legs.

- `k === 'danger'` covers military training routes and ranges (`MTR`, `MRT`, `MTA`), danger/alert/warning areas (`D`, `A`, `W`, e.g. `NZD*`), and non-free-flight aerial sporting/parachuting zones. Many are conditional by NOTAM or schedule, so hard-blocking `danger` eliminates flyable sites and corridors when inactive, while dropping `danger` routes pilots through active areas without warning.
- `k === 'notice'` includes published free-flight and gliding carve-out sectors inside controlled zones (such as `NZG755` inside `NZA756`, Queenstown CTR). Military Aerodrome Traffic Zones (`MATZ`) also arrive as `notice` and are already excluded from carve-outs via `n` and `s` tag matching (#1587).
- Discrete point sampling along legs can graze corners of hard-blocked `nogo` and `ctl` polygons between sample points.

## Decision

- Retain `k === 'danger'` polygons as a distinct `danger` kind in `decodeAirspaceMvtTile` ([airspace.ts](../../packages/xc/src/airspace.ts)) and query vertical overlap `[floor, ceil]` against local `groundM` via `touchesDanger` and `segmentTouchesDanger`.
- Never hard-block `danger` in `maxAltitudeM`, `grid-solver.ts`, or `leg-evaluator.ts`. Integrate legs across `danger` zones, accumulate `dangerDistM` in [leg-evaluator.ts](../../packages/xc/src/leg-evaluator.ts), and apply a soft ranking penalty in [task-optimizer.ts](../../packages/xc/src/task-optimizer.ts) (and turnpoint bucket scoring in [candidate-graph.ts](../../packages/xc/src/candidate-graph.ts)) so clear corridors outrank equivalent `danger`-crossing routes while `danger`-crossing routes remain available when no clear corridor exists.
- Expose an optional `dangerAirspace?: boolean` flag on `SuggestedXcRoute` and `routeEstimateResponseSchema` ([xc-route.ts](../../packages/contracts/src/xc-route.ts)), emitted only when `true`, and render a terse `Danger` badge with warning glyph on affected suggested route buttons in [route-suggestions.tsx](../../apps/preview/src/features/route/route-suggestions.tsx).
- Keep non-MATZ surface `notice` / gliding carve-outs (`NZG*`/`GLD`) active inside controlled zones up to their published ceiling; MATZ exclusion stays enforced via `n` and `s` tags (#1587).
- The pilot can request `controlled=include` for one estimate with complete airspace coverage. Relax only `ctl` floors and surface limits. Echo the option on the estimate, keep caches separate and show `Check clearance` on every resulting task, including shared links (#1810).
- Enforce exact segment-polygon intersection (`segmentMaxAltitudeM`) against hard-blocked `nogo` and `ctl` polygons across tile and antimeridian boundaries, clipping against qualifying `free` carve-outs along each sub-segment so carve-out corridors stay open while un-carved corners are rejected.

## Consequences

- Clear corridors win over equal-distance `danger`-crossing corridors; sites surrounded by `danger` airspace still return suggestions carrying a visible `Danger` badge.
- Straight legs cannot graze `nogo` corners between sample points. Default searches also enforce un-carved `ctl` corners.
- `dangerAirspace` is strictly optional on the `/route-estimate` JSON schema for backwards-compatible wire rollout, and `AIRSPACE_RULE_VERSION` in [xc-estimate.ts](../../apps/api/src/xc-estimate.ts) bumps to invalidate prior cached estimates.
- Segment intersection and danger queries add bounded work per sub-step, filtered by the existing 16×16 CSR spatial bins, polygon bounding boxes, and an index-level fast-exit when no `danger` polygons are present.

## Revisit when

- Live NOTAM or AUP/UUP schedule activation feeds become available per airspace volume, allowing active `danger` zones to be promoted to hard `nogo` and inactive ones cleared.
- OpenAIP publishes structured permanent-versus-conditional activation metadata for `notice` gliding sectors that supersedes name-based `MATZ` filtering.
