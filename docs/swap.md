# The swap

One deployment serves two web apps: v1 ([apps/preview](../apps/preview/README.md))
and v2 ([apps/web](../apps/web/README.md)). `FRONT` in
[scripts/fronts.ts](../scripts/fronts.ts) selects the app at `/`.

| `FRONT` | `/` | Also served |
|---|---|---|
| `'v1'` | v1 | v2 at `/v2/` |
| `'v2'` | v2 | v2 at `/v2/`, v1 at `/v1/` |

`/launches`, `/sites`, `/airspace`, the icons and `_headers` are shared. An
address of an app that is not in the deploy redirects to `/` with its query.

**Settings → Version** in each app opens the same view in the other one. It lists
`/versions.json`, which `fronts.ts` writes when both apps deploy
([@av/versions](../packages/versions/README.md)). A later version added there
appears in the settings of all of them. The choice is not stored: `/` opens
`FRONT`.

While v1 is in front, the tests, budgets and build of v2 cannot stop a deploy or
a publication. They run in [web.yml](../.github/workflows/web.yml), for pull
requests or by hand. [web-live.yml](../.github/workflows/web-live.yml) checks v2
with the forecasts of production and times both apps, and nothing ever waits for
it. If the build of v2 fails, the site deploys without v2 and
[deploy.yml](../.github/workflows/deploy.yml) opens an issue. Lint, type checks
and knip cover the whole repository, so their errors in v2 stop a deploy.

## Home screen

v2 installs from `/v2/` as a separate app, `Windmark v2`, and v1 stays
installed. The service worker at `/` serves `/v2/` offline too, caching v2's
manifest, page, and chunks on first visit to `/v2/` while keeping v1's initial
precache v1-only. Chrome does not offer the installation where v1 is installed,
but its menu has it. On an iPhone each icon has its own storage and does not
share saved places.

## Comparing

The [review of both versions](https://github.com/avlayers/av-layers/tree/30eb8fc09b0fb61b99c671893cbfe76885850a1d/docs/research/web-1542)
shows the same links on a phone and desktop and counts the steps for each pilot question.

```sh
pnpm build:site       # both apps in one site
pnpm build:site v2    # with v2 in front
pnpm compare          # both apps side by side at the same place and hour
pnpm smoke:web        # both apps against a local API, the swap, and the way back
pnpm speed:web        # first forecast and drawing times of both, phone and desktop
```

`build:site` takes the address of the API from `AV_API_BASE`. Without it the
site asks a local one.

- Links work in both apps. `/v2` before the `?` opens a link in v2.
- Saved places, the open route and its speed, the last view and the units have
  the same storage keys in both. Settings of v2 have keys with `wm.`.
- Deleting device data in v2 clears both versions. Open tabs reset to the map.
- A shared v2 forecast keeps the sender's wind limits and rounding. The reader
  sees speeds in their own units. Older links use km/h for the comparison.
- Tabs from the previous v1 build reach the new launch files through
  [a temporary redirect](../apps/preview/public/_redirects). Update its target
  when the launch files change.
- [apps/web/test/parity](../apps/web/test/parity/links.test.ts) compares v2 with
  the functions of v1: links, stored data, route files, glides, airspace limits,
  climb rates, clouds, warnings, ridge lift and the order of runs.
  [alps.integration.test.ts](../scripts/alps.integration.test.ts) compares every
  value of an hour with the charts of v1.

## Intended differences

- Verdict: v2 compares wind and gusts with the limits in the settings. Fixed rules
  judge direction, wind aloft, storms, rain, cloud, visibility, daylight and
  airspace ([checks.ts](../packages/pilot/src/call/checks.ts)). It names what
  decides. v1 rates hours with stars, the same for everyone.
- Storm risk: marginal in v2 up to three stars, where storm energy limits the
  day. v1 marks it with more stars too.
- Visibility: below 5 km marginal in v2, and below 1.5 km near the ground a no-go.
  v1 marks both as a caution.
- Units: v2 uses those of the settings. v1 uses those of a link if none are
  saved.
- Forecast: v2 shows the newest run and ignores `run=` in links of v1. It checks
  for a newer run every five minutes and changes to it once everything on the
  screen has loaded from it.
  v1 asks first.
- Time bar without an open place: v2 shows the launch that was open last while it
  is on the map, else the one closest to the centre, with its name on the map. It
  shows the centre itself only where there are no launches. v1 always shows the
  centre.
- Hours: a day of v2 has the hours with light, a day of v1 all 24.
- Launches without a listed height or direction get them from the terrain. Until
  that is loaded, those without a height have no verdict, and the others one
  without the wind direction. Views wider than about 50 km load it only for
  missing heights.
- Wind at a launch: v2 reads it at the height of the launch, v1 at 10 m above
  the ground of the model.
- Heights at a tow field: v2 counts from the field, v1 from the sea. The launch
  files do not name tow fields yet.
- Ridge lift: v2 has no colour on the lee side, in stable air, and from 32 km/h of
  wind or gusts of 42 km/h. v1 can hatch these areas, and its limits are 36 and
  44 km/h. v2 has no finer tiles at high zoom.
- Layout: v2 has a list of launches, beside the map from 1,180 px and closed at
  first. The map of v1 has none; `/launches` is a page of its own.
- Search without text: v2 lists the saved places and the nearest launches, v1
  recent ones too.
- Models: v2 compares the hours, the top of the lift and the gusts of one day. v1
  has a table of the days in the windgram with climb, top, wind and hazards, at
  the selected hour or at the peak of each day.
- Keys with another function in v2: N now, L layer list, C all pages of a launch,
  M next model, S vertical velocity, 3 the 3D view.
- Links with `driver=1` open the pickup page of v2. v1 ignores it.
- Browser translation is off in v2, because it replaces text nodes that the app
  updates.

## Not in v2

- The field Convergence. v2 has its lines and the vertical velocity, which a link
  to the field opens.
- Satellite pictures of a season. v2 has the cloud-free ones, the default of v1.
- XContest points of a route, and its FAI sectors and closing rings on the map.
- The five recent routes. v2 keeps the routes that the pilot saves.
- The check of a WRF forecast against the model that drives it.
- A switch for the hatching of hazards on XC reach. v2 always draws it.
- Buttons for a slower wing and a later start of a route. The speed is set below
  the side view and the start on the time bar, and all times, the line and the
  verdict follow.
- Links to other forecasts open Windy and Meteoblue with the wind at launch, not
  with the layer of the map.

## Before the swap

- [ ] Move the code for offline areas from `apps/preview/src/features/packs` and
      `src/sw` into a package, and use it for downloads in v2
      ([#1696](https://github.com/avlayers/av-layers/issues/1696)). Until then the
      page has no downloads; v2 reads areas that v1 has saved.
- [ ] Use `/v2/` for a week, on an iPhone and on an Android phone: 3D view,
      dragging the time over several days, installed app
      ([#1583](https://github.com/avlayers/av-layers/issues/1583)).
- [ ] Serve the [gaps](../packages/feed/src/gaps.ts) that v2 must not have on its
      first day.
- [x] Let the service worker answer `/v2/` offline, for apps installed from
      there ([#1667](https://github.com/avlayers/av-layers/issues/1667)).
- [ ] Choose the name of the installed app and of link previews. The manifest and
      the preview image say `AV Layers`, v2 says `Windmark`.
- [ ] Run `pnpm sites:build` once, so the launch files have closed launches and
      the last heights. First let it write which launches are tow fields:
      `scripts/sites.ts` reads `towing` and drops it. v2 then judges the wind
      along the line there, and no lee side.

## The swap

Set `FRONT` to `'v2'`. So that a deploy waits for the tests of v2, replace the
trigger `pull_request` of [web.yml](../.github/workflows/web.yml) with
`workflow_call`, and call it from [ci.yml](../.github/workflows/ci.yml):

```yaml
  web:
    uses: ./.github/workflows/web.yml
```

Change the concurrency group of `web.yml` to
`web-${{ github.workflow }}-${{ github.ref }}`, so that other workflows calling CI
cannot displace the check of a deploy.

Merge. The deploy then

1. moves the page of v1 to `/v1/` and puts the page of v2 at `/`,
2. writes `/sw.js` with the files of v2. An installed v1 receives it as an update
   and opens v2,
3. checks the new page before and after the release, as for every deploy.

To undo the swap, revert the commit and merge. Links, places and saved areas
stay valid in both directions.

## After the swap

When v1 is no longer needed, `apps/web` takes over what the site still gets
elsewhere:

- from `apps/preview`: the files in `public`, the launch pages with their
  `_worker.js`, the service worker, the content security policy in `_headers`
  and both files with licences;
- from `scripts/fronts.ts`: the page and the manifest at `/v2/`, where apps
  installed from there start.

Add permanent redirects from `/v1` and `/v1/` to `/`. Then delete `apps/preview`,
`apps/web/test/parity`, `scripts/fronts.ts` and the packages that `knip` reports
as unused.
