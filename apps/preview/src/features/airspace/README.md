# Airspace

Airspace a free-flight pilot must avoid, from openAIP (CC BY-NC 4.0), drawn on the map and charts while the ⋯ switch is on.

```sh
pnpm airspace:fetch output/airspace/raw                   # per-country exports, checked against the API with OPENAIP_API_KEY
pnpm airspace:build output/airspace/raw output/airspace/next [previous build dir]
```

- `airspace-format.ts` owns the rules both sides share: which OpenAIP types and classes draw and how (`airspaceKind`),
  limits as published (`airspaceLimit`, `limitText`), the conservative heights charts and the map cut use
  (`floorLowM`) and short names (`shortName`).
- `scripts/airspace.ts` writes z7 MVT tiles (extent 8192) with layers `area` (properties: `AreaProps`) and `label`
  (`LabelProps`), plus `counts.json`, `index.json`, `report.json` and `diff.md`.
- [`.github/workflows/airspace.yml`](../../../../../.github/workflows/airspace.yml) rebuilds weekly into a draft
  GitHub release `airspace-<date>` whose notes list added, removed and changed airspaces; publishing it redeploys.
  A shrink guard fails the build when the total drops over 5% or a country over 20% or to zero.
