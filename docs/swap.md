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

While v1 is in front, the tests, budgets and build of v2 hold up no merge and no deploy. They
run beside each pull request, and so does a check of v2 on production's forecasts. If v2 does
not build, the site deploys without it and
[opens an issue](operations.md#deploy-the-api-and-clients). Lint, types and unused code cover
the whole repository, so those errors in v2 do stop a deploy.

## Home screen

v2 installs from `/v2/` as an app of its own, `Windmark v2`, beside v1. The [service
worker](decisions/0006-service-worker.md#shell-precaching-and-registration) opens it
offline too. Where v1 is installed, Chrome has the installation of v2 only in its menu.
On an iPhone each icon has its own storage, so they do not share saved places.

## Comparing

```sh
pnpm build:site    # both apps in one site; add v2 to put v2 in front
pnpm compare       # both side by side at the same place and hour
pnpm smoke:web     # both against a local API, the swap, and the way back
pnpm speed:web     # first forecast and drawing times of both
```

`build:site` takes the address of the API from `AV_API_BASE`, else it uses the local one.

- Links work in both. `/v2` before the `?` opens one in v2.
- Both read the same saved places, open route, speed, last view and units. Settings of v2
  have keys with `wm.`.
- Deleting device data in v2 clears both.
- Parity tests hold v2 to the functions of v1, and every value of an hour to its charts.

The [review of both](https://github.com/avlayers/av-layers/tree/30eb8fc09b0fb61b99c671893cbfe76885850a1d/docs/research/web-1542)
has the same links on a phone and a desktop, and the steps for each question of a pilot.

## Intended differences

| | v1 | v2 |
|---|---|---|
| Verdict | Stars, the same for everyone | The pilot's limits for wind and gusts, fixed rules for the rest. Names what decides |
| Storm risk | Marked at any number of stars | Marginal, up to three stars |
| Visibility | A caution | Marginal below 5 km, a no-go below 1.5 km near the ground |
| Units | Those of a link, if none are saved | Those of the settings |
| Newer run | Asks first | Looks every 5 min and changes once everything on the screen has loaded from it |
| `run=` in a link | Opens that run | Ignored |
| Time bar without an open place | The centre of the map | The launch opened last while it is on the map, else the one closest to the centre. The centre where there are none |
| Hours of a day | All 24 | Those with light |
| Launch without a height or direction | As listed | Taken from the terrain. Until that loads, no verdict without a height, and none on the direction |
| Wind at a launch | 10 m above the model's ground | At the height of the launch |
| Heights at a tow field | From the sea | From the field, once the launch files name tow fields |
| Ridge lift | Can hatch the lee side and stable air. Stops at 36 km/h of wind or gusts of 44 | No colour there. Stops at 32 and 42. No finer tiles close up |
| List of launches | A page of its own | Beside a wide map, closed at first |
| Search without text | Saved, nearest and recent places | Saved places and the nearest launches |
| Comparing models | Days, in the Windgram: climb, top, wind, hazards | One day: hours, top of the lift, gusts |
| Keys | N convergence lines, L lift, C Convergence, M list of models, S ascent only, 3 three days | N now, L layers, C all pages of a launch, M next model, S vertical velocity, 3 the 3D view |
| `driver=1` in a link | Ignored | Opens the pickup page |
| Browser translation | On | Off, because it replaces text that the app updates |

## Not in v2

- The Convergence Field. v2 has its lines and the vertical velocity, which a link to the
  Field opens.
- Satellite pictures of a season. v2 has the cloud-free ones.
- XContest points of a route, its FAI sectors and its closing rings.
- The five recent routes. v2 keeps those that the pilot saves.
- The check of a WRF forecast against the model that drives it.
- A switch for the hatching of hazards on XC reach. v2 always draws it.
- Buttons for a slower wing and a later start. In v2 the speed is below the side view and the
  start on the time bar.
- Links that open another forecast on the layer of the map. v2 opens Windy and Meteoblue with
  the wind at launch.

## Before the swap

- [ ] Downloads in v2 ([#1696](https://github.com/avlayers/av-layers/issues/1696)): move
      the offline areas of v1 into a package. Until then v2 only reads areas saved in v1.
- [ ] A week of use on an iPhone and an Android phone: 3D view, dragging the time over
      several days, the installed app
      ([#1583](https://github.com/avlayers/av-layers/issues/1583)).
- [ ] The missing data, `GapId` in [`@av/feed`](../packages/feed/README.md), that v2 needs on
      its first day.
- [ ] One name for the installed app and link previews. The manifest and the preview image
      say `AV Layers`, v2 says `Windmark`.
- [ ] Tow fields. `pnpm sites:build` reads `towing` and drops it. Keep it, then build the
      launch files once, which also adds closed launches and the last heights. v2 then judges
      the wind along the line there, and no lee side.

## The swap

Set `FRONT` to `'v2'`. So that a deploy waits for the tests of v2, change their
[workflow](../.github/workflows/web.yml): replace the trigger `pull_request` with
`workflow_call`, and set the concurrency group to
`web-${{ github.workflow }}-${{ github.ref }}`, so that no other caller of CI can displace the
check of a deploy. Then call it from CI:

```yaml
  web:
    uses: ./.github/workflows/web.yml
```

Merge. The deploy moves v1 to `/v1/`, puts v2 at `/`, and checks the new page before and after
the release. An installed v1 receives v2 as an update.

To undo the swap, revert the commit and merge. Links, places and saved areas stay valid in both
directions.

## After the swap

When v1 is no longer needed, `apps/web` takes over what the site still gets elsewhere:

- from `apps/preview`: the public files, the launch pages with their Worker, the service
  worker, the content security policy and the licences
- from `pnpm fronts`: the page and the manifest at `/v2/`, where apps installed from there start

Redirect `/v1` and `/v1/` to `/` for good. Then delete `apps/preview`, the parity tests,
`pnpm fronts`, and the packages that `knip` reports as unused.
