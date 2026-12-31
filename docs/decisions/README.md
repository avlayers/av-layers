# Decision records

Each record documents one expensive-to-reverse choice: context, decision,
consequences, and revisit triggers. Add records in the same pull request as the
change. Number sequentially, keep numbers permanent, and mark replaced records
`Superseded by NNNN`.

| # | Decision |
|---|---|
| [0001](0001-agpl-and-cla.md) | License the repository under AGPL-3.0-only with a contributor licence agreement |
| [0002](0002-libraries-and-kept-infrastructure.md) | Use maintained libraries for generic infrastructure; keep listed code where a library has a named gap |
| [0003](0003-four-map-themes.md) | Ship four map themes as data records |
| [0004](0004-raster-stays-on-maplibre.md) | Keep the lift and rain raster on MapLibre sources (superseded: numeric map data replaced it and the reader is retired) |
| [0005](0005-route-editor-is-custom.md) | Edit the route planner's line with a purpose-built MapLibre editor |
| [0006](0006-service-worker.md) | Serve the app shell and held forecast builds from one service worker using the Cache API |
| [0007](0007-profile-groups-follow-shards.md) | Keep atmospheric profiles in their build shard's frame groups |
| [0008](0008-one-shell.md) | Replace the preview's controls with one shell: Clock, Field dock, wind column, sheets |
| [0009](0009-ridge-tiles-are-r2-objects.md) | Store Ridge responses per tile and zoom in R2, with a write-once manifest per build |
| [0010](0010-mcp-server.md) | Serve assistant tools from a separate MCP Worker under a spend cap |
| [0011](0011-satellite-tile-proxy.md) | Route satellite imagery through a separate tile Worker |
| [0012](0012-point-reads-trust-immutable-keys.md) | Point reads trust immutable keys and stored SHA-256, not R2 ETags |
| [0013](0013-standalone-webgl2-snowglobe.md) | Render the 30 km 3D launch, glide, and route basin in a lazy standalone WebGL2 canvas (superseded by 0016) |
| [0014](0014-two-front-ends.md) | Build the redesign as a second web app and deploy both until the swap |
| [0015](0015-xc-airspace-danger-soft-avoidance.md) | Soft-avoid OpenAIP `danger` airspace in XC task suggestions with a cockpit badge |
| [0016](0016-shared-3d-engine.md) | Render the 3D view of both web apps with one three.js engine |
