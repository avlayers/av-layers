# Glide reach

The ground a wing can reach from a launch, in still air or in the wind of the hour. It
opens from the point card or from a turnpoint of a route.

## Calculation

[Science](../../../../../docs/science.md#glide-reach) has the rules for clearance and
arrival, `sinkMs` the sink rate, `GLIDE_DEFAULT_SETTINGS` the defaults. Wind and terrain
can both have gaps: **Wind gap** marks a reach computed with incomplete wind, and
missing terrain hides the flight in 3D.

The reach is computed in a worker that keeps the terrain between hours and runs only the
latest hour asked for. A pinned arrival gets its own track, traced to the exact point with
the wind of one instant.
