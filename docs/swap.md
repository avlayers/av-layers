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

While v1 is in front, the tests, budgets and build of v2 cannot stop a deploy.
They run in the `web` job of [ci.yml](../.github/workflows/ci.yml), which a
deploy skips. If the build of v2 fails, the site deploys without v2 and
[deploy.yml](../.github/workflows/deploy.yml) opens an issue. Lint, type checks
and knip cover the whole repository, so their errors in v2 stop a deploy.

## Home screen

v2 installs from `/v2/` as a separate app, `Windmark v2`, and v1 stays
installed. It needs a connection: the service worker belongs to the app at `/`.
Chrome does not offer the installation where v1 is installed, but its menu has
it. On an iPhone each icon has its own storage and does not share saved places.

## Comparing

```sh
pnpm build:site       # both apps, as deployed
pnpm build:site v2    # with v2 in front
pnpm compare          # both apps side by side at the same place and hour
pnpm smoke:web        # both apps against a local API, the swap, and the way back
```

- Links work in both apps. `/v2` before the `?` opens a link in v2; **You → v1**
  opens the view of v2 in v1.
- Saved places, the open route, the last view and the units have the same
  storage keys in both. Settings of v2 have keys with `wm.`.
- [apps/web/test/parity](../apps/web/test/parity/links.test.ts) compares v2 with
  the functions of v1: links, stored data, route files, glides, airspace limits,
  ridge lift and the order of runs.
  [alps.integration.test.ts](../scripts/alps.integration.test.ts) compares every
  value of an hour with the charts of v1.

## Intended differences

- Units: v2 uses those of the settings. v1 uses those of a link if none are
  saved.
- Forecast: v2 shows the newest run and ignores `run=` in links of v1. It changes
  to a newer run once that is loaded, at most five minutes after its release.
  v1 asks first.
- Time bar without an open place: v2 shows the launch closest to the centre of
  the map, with its name on the map. v1 shows the centre of the map.
- Launches without a known height have a name but no verdict until the height is
  loaded.
- Wind at a launch: v2 reads it at the height of the launch, v1 at 10 m above
  the ground of the model.
- Ridge lift: v2 has no colour where v1 has hatching (lee side, stable air, wind
  above 32 km/h), and no finer tiles at high zoom.

## Before the swap

- [ ] Move the code for offline areas from `apps/preview/src/features/packs` and
      `src/sw` into a package, and use it for downloads in v2. Until then the
      page has no downloads; v2 reads areas that v1 has saved.
- [ ] Use `/v2/` for a week, on an iPhone and on an Android phone: 3D view,
      dragging the time over several days, installed app.
- [ ] Serve the [gaps](../packages/feed/src/gaps.ts) that v2 must not have on its
      first day.
- [ ] Let the service worker answer `/v2/` offline, for apps installed from
      there.
- [ ] Choose the name of the installed app and of link previews. The manifest and
      the preview image say `AV Layers`, v2 says `Windmark`.
- [ ] Run `pnpm sites:build` once, so the launch files have heights and closed
      launches.

## The swap

Set `FRONT` to `'v2'`, remove the `if` of the `web` job in
[ci.yml](../.github/workflows/ci.yml) so a deploy waits for the tests of v2, and
merge. The deploy then

1. moves the page of v1 to `/v1/` and puts the page of v2 at `/`,
2. writes `/sw.js` with the files of v2. An installed v1 receives it as an update
   and opens v2,
3. checks the new page before and after the release, as for every deploy.

To undo the swap, restore both lines and merge. Links, places and saved areas
stay valid in both directions.

## After the swap

When v1 is no longer needed, move the shared public files, the launch pages and
the service worker into `apps/web`. Then delete `apps/preview`,
`apps/web/test/parity`, the packages that `knip` reports as unused, and
`scripts/fronts.ts`.
