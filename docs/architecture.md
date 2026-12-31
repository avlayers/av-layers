# Architecture

The batch pipeline downloads weather data and writes immutable forecast files to a
private R2 bucket. A Cloudflare Worker serves them to the web apps and other clients.

```mermaid
flowchart LR
  sources["Weather sources"] --> batch["Batch builder"]
  batch --> files["Map data, point data<br/>and manifest"]
  files --> r2["Private R2 bucket"]
  r2 --> api["API Worker"]
  api --> clients["Web apps, MCP<br/>and API clients"]
```

[av-clock](https://github.com/avlayers/av-clock) starts a build when a GRIB source is
ready, [av-wrf](https://github.com/avlayers/av-wrf) after each
[run it commits](extensions.md#publish-an-external-cycle).

## Workspace map

| App | Does |
| --- | --- |
| [batch](../apps/batch/README.md) | Builds, checks and publishes forecasts |
| [api](../apps/api/README.md) | Serves forecasts over HTTP |
| [preview](../apps/preview/README.md) | The web app in front (v1), with the launch pages |
| [web](../apps/web/README.md) | The redesigned web app (v2), deployed with v1 until [the swap](swap.md) |
| [mcp](../apps/mcp/README.md) | Forecast tools for AI assistants |
| [tiles](../apps/tiles/README.md) | Satellite imagery for the maps |
| [archive](../apps/archive/README.md) | Keeps forecasts after their builds expire |

| Package | Holds |
| --- | --- |
| [contracts](../packages/contracts/README.md) | Formats, models, layers, grids and palettes |
| [client](../packages/client/README.md) | API requests, map transport and the route method |
| [packs](../packages/packs/README.md) | Areas saved for use without signal |
| [records](../packages/records/README.md) | Packed samples, profiles and wind columns |
| [forecast](../packages/forecast/README.md) | Forecast fields from model columns |
| [soaring](../packages/soaring/README.md) | Lift, climb, convergence and star ratings |
| [thermodynamics](../packages/thermodynamics/README.md) | Moist air and parcels |
| [solar](../packages/solar/README.md) | Sun position and daylight |
| [xc](../packages/xc/README.md) | XC reach and suggested tasks |
| [route3d](../packages/route3d/README.md) | The 3D view of both web apps: terrain, sky, flight and airspace |
| [versions](../packages/versions/README.md) | What the two web apps share: addresses, storage keys, link defaults |

The packages of v2 import only from those above them. `map`, `ui` and `sample` do not
import each other. `tokens`, `sky`, `map`, `ui`, `charts`, `windgram` and `route3d` hold a look. Every
other package works under any front end, and [lint](../scripts/lint-layers.ts) keeps it so.

| Package | Holds |
| --- | --- |
| [air](../packages/air/README.md) | Lift, clouds and wind of an hour, and the rules that find them |
| [pilot](../packages/pilot/README.md) | Verdicts against a pilot's limits, glides and routes |
| [feed](../packages/feed/README.md) | Everything the app shows, behind one interface |
| [state](../packages/state/README.md) | What the app is doing: commands, navigation, time, links, settings and verdicts |
| [tokens](../packages/tokens/README.md) | Colours, sizes, fonts, scales and icons |
| [sky](../packages/sky/README.md) | Drawings of the air |
| [map](../packages/map/README.md) | Map and gestures |
| [ui](../packages/ui/README.md) | Buttons, sliders, marks and panes |
| [charts](../packages/charts/README.md) | The Windgram and the Sounding of a place, in both apps |
| [windgram](../packages/windgram/README.md) | v1's charts of a point, with its Meteogram, and its route profile |
| [sample](../packages/sample/README.md) | An invented week for tests and the demo |

## Build and storage

[Contracts](../packages/contracts/README.md) hold the configuration of every model.

```mermaid
flowchart TB
  adapter["Source adapter"] --> normalized["NormalizedFrame"]
  normalized --> frame["@av/forecast<br/>fields and status flags"]
  frame --> solar["@av/solar<br/>daylight"]
  frame --> soaring["@av/soaring<br/>lift"]
  soaring --> thermo["@av/thermodynamics<br/>parcels"]
```

1. An adapter for [indexed GRIB](../apps/batch/src/indexed-grib/README.md),
   [split GRIB](../apps/batch/src/split-grib/README.md) or
   [WRF Zarr](../apps/batch/src/wrf-zarr/README.md) turns a source into columns with
   units, missing masks and time intervals.
2. Native fields come from those columns. Lift is solved again over
   [fine terrain](../apps/batch/src/terrain/README.md) ([science](science.md#terrain-columns)).
3. Hosted builds run in [parallel shards](../apps/batch/README.md#parallel-builds).
   [Data](data.md#on-disk-format) describes the files.
4. Publication verifies every object, then swaps the model's latest-build pointer and
   checks the live API.
5. A job beside publication derives the [XC file](operations.md#xc-file). Afterwards, jobs
   derive the [series copy](operations.md#series-copy) and the
   [launch file](operations.md#launch-file), and the
   [archive](operations.md#forecast-archive) keeps what outlives the build.

[Ridge lift](../apps/batch/src/ridge/README.md) needs no build: the browser multiplies
static terrain tiles by the wind of the hour.

## Serving

The API reads R2 through its caches, within [serving budgets](serving-budgets.md). A client
takes a build id once and reads everything from that build.

### Choosing weather inputs

Start with the pinned build and what the caller needs. Before you reuse a copy, match its
grid, hours, units, status flags and sampling rule.

| Caller needs | Read | Limits |
| --- | --- | --- |
| Map tiles, or many hours of them | Map data. The series copy holds the same chunks by hour | Native wind and sea-level pressure (`MAP_ONLY_FIELDS`) have no series |
| Point values, profiles or launch weather | Samples and profiles | Each keeps its own grid and levels. Profiles also read fine terrain. The launch file has a part of it for named launches |
| Weather along a route | Route packs, through `@av/client` | Version 2 keeps categories on native cells |
| XC reach or suggested tasks | `@av/client`, or the lattice of `@av/xc` | Both share one weather reduction. Its pooled inputs cannot give back a cell or a profile |

[#1606](https://github.com/avlayers/av-layers/issues/1606) tracks where callers still differ; see the [route forecast reuse study](research/route-forecast-reuse.md) for the 10-model replay, caller substitution blockers and browser milestones.
