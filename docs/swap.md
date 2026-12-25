# The swap

Two web apps ship in one deployment: v1 ([apps/preview](../apps/preview/README.md))
and v2 ([apps/web](../apps/web/README.md)). `FRONT` in
[scripts/fronts.ts](../scripts/fronts.ts) names the one that answers at `/`.

| `FRONT` | `/` | beside it |
|---|---|---|
| `'v1'` | v1 | v2 at `/v2/` |
| `'v2'` | v2 | v1 at `/v1/` |

`/launches`, `/sites`, `/airspace`, icons and `_headers` are one set of files
in both cases. `/v2/` keeps answering after the swap, for links and icons from
the time before it.

With v1 in front nothing in v2 stops a deploy: its tests and budgets run in a
[job](../.github/workflows/ci.yml) of their own, and where it does not build the
site ships without it and `/v2/` leads to v1.

## On the home screen

Installed from `/v2/`, v2 is an app of its own, `Windmark v2`, and v1 stays the
app it is. It opens with a signal only: the service worker belongs to `/`.
Where v1 is installed Chrome makes no offer at `/v2/`; its menu adds the icon.
On an iPhone every icon has a storage of its own, so places are not shared
there.

## Side by side

```sh
pnpm build:site       # both, as a deploy ships them
pnpm build:site v2    # the same with v2 in front
pnpm compare          # one page, both apps, the same place and hour
pnpm smoke:web        # the built site against a local API, then the swap
```

- An address works in both: put `/v2` in front of its `?`.
  **You → v1** in v2 opens the same view in v1.
- Saved places, the open route, the last view and units are shared in a browser.
  v2 keeps its own settings under `wm.*`.
- [test/parity](../apps/web/test/parity/links.test.ts) runs v1's own functions against v2's:
  links both ways, route files, airspace ceilings, storage.
  [alps.integration.test.ts](../scripts/alps.integration.test.ts) compares every
  number of a served hour with the old charts.

## Different on purpose

- v2 shows the reader's own units; v1 takes them from a link when none are saved.
- v2 opens the newest forecast. It ignores `run=`, the forecast a v1 briefing link
  is pinned to.
- Over the bare map the bar of hours speaks for the launch nearest the middle,
  and the map says its name. v1 rates the middle of the map itself.
- A launch shows by name before its height is known, and is judged after.
- The wind at a launch is read at the launch's own height. v1 reads it 10 m above
  the ground of the grid.
- A newer run takes over by itself within five minutes, once it is loaded. v1 asks.
- The ridge layer shows the lift v1 shows, from the same tiles, and leaves out
  what v1 hatches: the lee side, stable air and wind over 32 km/h. It does not
  look upwind for a hill that shelters the slope.

## Before the swap

- [ ] v1's pack code moves out of `apps/preview/src/features/packs` and
      `src/sw` into a package, and v2's offline page downloads with it. Until
      then that page is a blank spot; areas already on a phone serve both apps.
- [ ] `pnpm smoke:web` and a week of real use at `/v2/`.
- [ ] A look on an iPhone and an Android phone: 3D, long day scrubbing, the
      installed app.
- [ ] The [gaps](../packages/feed/src/gaps.ts) that must not be blank on day one
      are served.

## Swap

Set `FRONT` to `'v2'`, take the `if` off the `web` job in
[ci.yml](../.github/workflows/ci.yml) so that a deploy waits for v2's tests, and
merge. The deploy then

1. moves v1's page to `/v1/` and puts v2's at `/`,
2. writes `/sw.js` again with v2's files. A phone that has v1 installed takes it
   as an update and opens v2,
3. checks the new shell before and after the release, as it does today.

Setting both back undoes all of it. Links, places and downloaded areas
stay as they are in both directions.

## After the swap

Once v1 is no longer needed, delete `apps/preview/src` except `launches`, its
`index.html`, `apps/web/test/parity`, and the packages only it uses. Move the
shared public files, the launch pages and the service worker into `apps/web`.
`knip` names what nothing reaches any more. `scripts/fronts.ts` goes last.
