# The swap

One deployment serves two web apps, [v1](../apps/preview/README.md) and
[v2](../apps/web/README.md). `FRONT`, which `pnpm fronts` reads, selects the app
at `/`.

| `FRONT` | `/` | Also served |
|---|---|---|
| `'v1'`, today | v1 | v2 at `/v2/` |
| `'v2'` | v2 | v2 at `/v2/`, v1 at `/v1/` |

Launch pages, airspace and icons are shared. **Settings → Version** opens the same view in the
other app. The choice is not stored: `/` opens `FRONT`. The address of an app that is not in
the deploy redirects to `/` with its query.

CI runs the tests, budgets and build of v2 through
[web.yml](../.github/workflows/web.yml), so failures in v2 stop merges and deploys.
[Live checks](../.github/workflows/web-live.yml) run v2 on production's forecasts beside each
pull request without gating merges. If v2 does not build during a deploy, the site ships v1
without it and [opens an issue](operations.md#deploy-the-api-and-clients).

## Home screen

v2 installs from `/v2/` as an app of its own, `Windmark v2`, beside v1. The [service
worker](decisions/0006-service-worker.md#shell-precaching-and-registration) opens it
offline too. Where v1 is installed, Chrome has the installation of v2 only in its menu.
On an iPhone each icon has its own storage, so they do not share saved places.

## Comparing

```sh
pnpm build:site    # both apps in one site, with v2 in front if you add v2
pnpm compare       # both side by side at the same place and hour
pnpm speed:web     # first forecast and drawing times of both
```

`build:site` takes the address of the API from `AV_API_BASE`, else it uses the local one.

- Links work in both. `/v2` before the `?` opens one in v2.
- Both read the same saved places, open route, speed, last view and units. Settings of v2
  have keys with `wm.`.
- Deleting device data in v2 clears both.
- Parity tests hold v2 to the functions of v1, and every value of an hour to its charts.

Both draw the Windgram and the Sounding with [`@av/charts`](../packages/charts/README.md).

The [review of both](https://github.com/avlayers/av-layers/tree/30eb8fc09b0fb61b99c671893cbfe76885850a1d/docs/research/web-1542)
has the same links on a phone and a desktop, and the steps for each question of a pilot.

## Intended differences

| | v1 | v2 |
|---|---|---|
| Verdict | Stars, the same for everyone | The pilot's limits for wind and gusts, fixed rules for the rest. Names what decides |
| Storm risk | Marked at any number of stars | Marginal, up to three stars |
| Visibility | A caution | Marginal below 5 km, a no-go below 1.5 km near the ground |
| Daylight | Night after sunset, no verdict | In limits from sunrise to sunset, marginal during civil twilight (to 6° below the horizon), no-go after it |
| Units | Those of a link, if none are saved | Those of the settings |
| Newer run | Asks first | Looks every 5 min and changes once everything on the screen has loaded from it |
| `run=` in a link | Opens that run | Ignored |
| Time bar without an open place | The centre of the map | The launch opened last while it is on the map, else the one closest to the centre. The centre where there are none |
| Hours of a day | All 24 | Those with light |
| Launch without a height or direction | As listed | Taken from the terrain. Until that loads, no verdict without a height, and none on the direction |
| Wind at a launch | 10 m above the model's ground | At the height of the launch |
| Heights in a launch's charts | From the launch at first. The page's AGL/MSL switch sets them, and a tap on the scale sets the switch. A tow field's from the field | From the sea at first. A tow field's from the field, once the launch files name tow fields |
| Ridge lift | Can hatch the lee side and stable air. Stops at 36 km/h of wind or gusts of 44 | No colour there. Same wind and gust limits. No finer tiles close up |
| List of launches | A page of its own | Beside a wide map, closed at first |
| Search without text | Saved, nearest and recent places | Saved places and the nearest launches |
| Comparing models | Days, in the Windgram: climb, top, wind, hazards | One day: hours, top of the lift, gusts |
| Keys | N convergence lines, L lift, C Convergence, M list of models, S ascent only, 3 three days | N now, L layers, C all pages of a launch, M next model, S vertical velocity, 3 the 3D view |
| `driver=1` in a link | Ignored | Opens the pickup page |
| Browser translation | On | Off, because it replaces text that the app updates |
| Rain | in/h with imperial units | mm/h in every country |
| Light rain | `<0.1` or 0.1 in the Windgram from 0.04 mm/h | No number at 0.1 mm/h or less |
| Top of the lift in weak climb | At a place below 0.35 m/s too | None at a place below 0.35 m/s. The map colours it in both |
| Top of the lift where the map has none | From the column in the Windgram and Sounding. None on the point card, routes and MCP | From the column everywhere |
| Finest run ends before 14:00 | That run while it lasts | A longer run for the whole day |
| Days 4 and later | Rounded | Exact, in a pale colour |
| Half-hour time zones | Hours at half past | Full hours, with the forecast of half past |
| Freezing rain | Sleet | Freezing rain |
| Weak lift on a route | Below 0.75 m/s, down to any climb | Below 0.5 m/s. Below 0.35 m/s No lift, a no-go |
| Wind on a route or glide | Mean of the boundary layer | At the wing's mean height |
| No progress | 1.0 m/s or less on a route, below 0.1 m/s in a glide | Below 1.4 m/s in both |
| Arrival time on a route | A window for a pace 20 % faster or slower | One time. The pickup page gives every arrival 21 min before to 30 min after. A driver link from the assistant keeps the assistant's time until the departure or the line changes |
| Time zone of a route's times | Always named beside start and arrival | The start's zone, named on the pickup page and in the driver's message when the landing's UTC offset differs |
| Glide paths | 16 directions | Any angle, 6 to 24 m higher at arrival in the median |
| Least glide arrival | 0 m. 10 m above the ground from a place that is not a launch | 50 m. 300 m above the ground from a place that is not a launch |

## Not in v2

- Of v1's offline areas: adding a Windgram point to an area, the outlines and corner marks of
  areas on the map, the hints of the models an area holds in the list of models, and the 3D
  view inside an area.
- The Convergence Field. v2 has its lines and the vertical velocity, which a link to the
  Field opens.
- Satellite pictures of a season. v2 has the cloud-free ones.
- The five recent routes. v2 keeps those that the pilot saves.
- The check of a WRF forecast against the model that drives it.
- Buttons for a slower wing and a later start. In v2 the speed is below the side view and the
  start on the time bar.
- Links that open another forecast on the layer of the map. v2 opens Windy and Meteoblue with
  the wind at launch.

## Before the swap

- [ ] Downloads in v2 ([#1696](https://github.com/avlayers/av-layers/issues/1696)) over
      [`@av/packs`](../packages/packs/README.md): v2 saves areas and keeps them up to date,
      with starred launches, like v1.
- [ ] Keeping a route offline from v2's planner
      ([#2522](https://github.com/avlayers/av-layers/issues/2522)). Until then v2 keeps and
      refreshes the route that v1 kept, and cannot keep or drop one.
- [ ] Download on v2's launch page ([#2523](https://github.com/avlayers/av-layers/issues/2523)).
- [ ] A week of use on an iPhone and an Android phone: 3D view, dragging the time over
      several days, the installed app
      ([#1583](https://github.com/avlayers/av-layers/issues/1583)).
- [ ] The Meteogram. The owner prefers v1's
      ([#2130](https://github.com/avlayers/av-layers/issues/2130)).
- [ ] The missing data, `GapId` in [`@av/feed`](../packages/feed/README.md), that v2 needs on
      its first day.
- [ ] One name for the installed app and link previews. The manifest and the preview image
      say `AV Layers`, v2 says `Windmark`.
- [ ] Tow fields. `pnpm sites:build` reads `towing` and drops it. Keep it, then build the
      launch files once, which also adds closed launches and the last heights. v2 then judges
      the wind along the line there, and no lee side.
- [ ] Deploy MCP with `/v1/` `app_url` links (`apps/mcp/src/runs.ts`) so pinned runs and task
      schedules keep opening in v1 after the swap.

## The swap

Set `FRONT` to `'v2'` and merge. The deploy moves v1 to `/v1/`, puts v2 at `/`, and checks the
new page before and after the release. An installed v1 receives v2 as an update.

To undo the swap, revert the commit and merge. Links, places and saved areas stay valid in both
directions.

## After the swap

When v1 is no longer needed, `apps/web` takes over what the site still gets elsewhere:

- from `apps/preview`: the public files, the launch pages with their Worker, the service
  worker, the content security policy and the licences
- from `pnpm fronts`: the page and the manifest at `/v2/`, where apps installed from there start

Redirect `/v1` and `/v1/` to `/` for good; MCP `app_url` links then open the latest forecast in
v2 and lose their run pin. Then delete `apps/preview`, the parity tests, `pnpm fronts`, and the
packages that `knip` reports as unused.
