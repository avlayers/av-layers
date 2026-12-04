# Decision records

Each record explains one choice that is expensive to reverse: the context, the
decision, its consequences, and when to revisit it. Add a record in the same
pull request as the change it explains. Number records in order and never reuse
a number; mark a replaced record "Superseded by NNNN".

| # | Decision |
|---|---|
| [0001](0001-agpl-and-cla.md) | License the repository under AGPL-3.0-only with a contributor licence agreement |
| [0002](0002-libraries-and-kept-infrastructure.md) | Use libraries for generic infrastructure; keep the listed code where a library has a named gap |
| [0003](0003-four-map-themes.md) | Ship four map themes as data records |
| [0004](0004-raster-stays-on-maplibre.md) | Keep the lift and rain raster on MapLibre sources, split by concern, until value tiles exist |
| [0005](0005-route-editor-is-custom.md) | Edit the route planner's line with a small purpose-built editor, not a drawing library |
| [0006](0006-service-worker.md) | Serve the app shell and held forecast builds from one service worker, built by a small Vite plugin around `workbox-precaching` |
