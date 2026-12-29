# Wind hazard replay

How other wind limits would have judged a past forecast, against those of the
[stars](../science.md#hazards-cautions-night-and-bit-encoding)
([#1022](https://github.com/avlayers/av-layers/issues/1022)).

## A whole frame

```sh
pnpm exec tsx scripts/star-wind-study.ts "$model" "$cycle" "$hour" "$source" "$terrainManifest"
```

`source` is the local forecast cache or a WRF store, and `terrainManifest` the sparse manifest
under `terrain/prepared/{hash}/`. For an old WRF receipt, append the ID of its
parent model if that has changed since.

The script first checks that its v19 stars equal those of `deriveFrame`. Then it changes one rule at a
time and repeats the weather and neighbour passes. Cells in the dark or with missing data keep
their stars.

- `v18Limits`: the speeds before v19 on the heights of v19: gusts of 44 km/h, wind of 45 km/h in
  one band (in mountains 36 km/h up to the ridges, 40 km/h above them) or 38 km/h in two
- `gust55`, `low55`, `ridge60`, `noPair`, `C`: other hazard limits above the caution
- `gained`, `lost`: hazards more and fewer than v19. Of the lost ones, `noLift` have 0 stars and
  `cautions` at most ½. `maxCell` is the grid index of the most stars won back.

## Published profiles

The issue has a sample of profiles attached. Unzip it, then:

```sh
pnpm exec tsx scripts/star-profile-study.ts native-profiles.jsonl terrain-cache \
  https://windy-av-api-production.jdorrance.workers.dev > replay.jsonl
```

The first run downloads the terrain of their builds. Those expire, so keep the cache, and leave
out the address to replay without the API.

Each line compares hazards and wind checks on the rounded profile. Zero means that the check
cleared. Profiles with missing data or no lift are skipped. Storms nearby, neighbour changes and
stars won back need the whole frame.
