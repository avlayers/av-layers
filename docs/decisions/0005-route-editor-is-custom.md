# 0005. The route planner edits its line with its own small editor

**Status:** accepted, 2026-12-03

## Context

The route planner needs one editable polyline on the map: drag a turnpoint,
drag a midpoint to insert one, append with a long press or right-click, delete
with a double-click, right-click or a Delete bubble, and draw the whole route
in one stroke. Drags must snap to launches and must not pan the map; a tap on
the line must not open the point card.

General drawing libraries for MapLibre (terra-draw is the maintained one) cover
many shapes and modes. terra-draw is about 5.4 MB unpacked, brings its own
selection and styling model, and would still need adapters for launch snapping,
the point card's click guard, the dismiss stack and the theme colours.

## Decision

Keep a purpose-built editor, [route-editor.ts](../../apps/preview/src/features/route/route-editor.ts):
one GeoJSON source, MapLibre layers styled from the theme, pointer handlers in
the capture phase, and Douglas–Peucker simplification for the one-stroke draw.
It implements `MapChannel`, so theme changes and teardown follow every other
channel. Pure geometry and encodings live in
[route-model.ts](../../apps/preview/src/features/route/route-model.ts) and are
tested in Node.

## Consequences

- The planner chunk stays small and loads only when a route opens.
- The editor supports one open line. Polygons, circles and multi-line editing
  are out of scope.
- Gesture behaviour (touch long press, mouse right-click, double-click) is ours
  to test on new browsers.

## Revisit when

The app needs to edit other shapes (airspace sketches, areas), or a drawing
library small enough to load lazily covers snapping and click guards without
adapters.
