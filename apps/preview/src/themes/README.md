# Map themes

A theme is one record, `ThemeRecord`: basemap paint, lift and rain ramps, cloud style, and
the colours of isobars, rain edges and legends. With satellite imagery on, the map draws
with Slate whichever theme is chosen.

To add one, list it in `THEME_PICKER`, `LIFT` and `PAINT`. The picker follows that order,
and the first is the default. A theme that goes away leaves its id in `RETIRED_THEMES`, so
old links open its nearest relative.

After an intended change of colour, renew the fingerprints:

```sh
UPDATE_THEME_GOLDEN=1 pnpm vitest run theme-golden
```
