# Ridge in a 60 km offline area

Start [#1008](https://github.com/avlayers/av-layers/issues/1008) with z10
terrain and the weather chunks needed at the edges. Terrain alone adds
8.3–8.9 MB per cold pack. Optional z11 adds another 44–70% and currently
needs an online refinement pass.

## Production reads · 21 December 2026 UTC

[Base](../../apps/preview/src/features/ridge/ridge-release.ts)
`ridge-v2-fa356a37-20261219T0000Z` includes a 13,274 B manifest.
Detail `ridge-v3-fa356a37-20261220T164631Z` adds a 28,693 B manifest.
Each row starts cold. Requests include manifests. Bytes are measured HTTP
response bodies including the compressed payload. Storing them unchanged
takes the same bytes before cache metadata and filesystem overhead.

| Area | Option | Requests | Wire B | Stored body B | Flat / unbuilt / failed |
| --- | --- | ---: | ---: | ---: | --- |
| Alps | z10 | 37 | 8,927,416 | 8,927,416 | 0 / 0 / 0 |
| Alps | z10 + z11 | 74 | 15,148,917 | 15,148,917 | 0 / 0 / 0 |
| Queenstown | z10 | 37 | 8,308,651 | 8,308,651 | 0 / 0 / 0 |
| Queenstown | z10 + z11 | 63 | 11,962,710 | 11,962,710 | 0 / 0 / 0 |

With z10 held, detail adds 37 requests and 6,221,501 B in the Alps or 26
and 3,654,059 B in Queenstown. Both complete packs share two manifests,
giving 135 unique GETs and 27,069,660 B together. Reuse by immutable build
and path would cost zero requests and zero additional bytes on a full hit.
The [current pack](../../apps/preview/src/features/packs/pack-assets.ts)
holds Mapterhorn DEMs separately. Those keys save zero Ridge bytes.

### Footprint

Centres ±30/111.32° latitude, divided by cosine of centre latitude for longitude.
West, south, east, north in degrees:

- Alps `6.662399198, 45.680506648, 7.437600802, 46.219493352`
- Queenstown `168.278679135, −45.299493352, 169.041320865, −44.760506648`

For every intersecting map tile at z9, z10 and z11, union
[responseTiles](../../apps/preview/src/features/ridge/ridge-tile.ts) with
`u = v = Float32Array.of(-8, 8)` m/s. This includes all four 8 km margins.
The four z9 tiles in each box alone reach 36 parents. Only the visible z11
children need detail. The [worker](../../apps/preview/src/features/ridge/ridge.worker.ts)
uses parents for lee. The packs span many views. A single refinement still
fits at most 16 children and 64 decoded tiles overall.

West-edge midpoint check at z10, `v = 0`. All returned parents were stored.

| Area | Map x/y | Westerly +8 m/s | Easterly −8 m/s |
| --- | --- | --- | --- |
| Alps | 530/364 | 529/364, 530/364 | 530/364, 531/364 |
| Queenstown | 990/655 | 989/655, 990/655 | 990/655, 991/655 |

### Weather still needed

[Ridge](../../apps/preview/src/features/ridge/ridge-field.ts) samples a 17 × 17
lattice including the far edges of each whole map tile. For each saved map
hour, [packTiles](../../packages/client/src/client-pack-plan.ts) includes
surface and 100 m AGL wind overviews, fine cells and available field levels
for 10 m gust and the stability bits in `surface-lcl-msl`. A point forecast
alone supplies no lattice.

For a geometry check, compare [tilesForBounds](../../packages/client/src/client-wind-sampling.ts)
on the pack and the enclosing z9 tiles, using the configured grids without
sparse masks. Count 64-cell spans with four cells of padding for stride-2 wind
and two for stride-1 fields. At the west midpoints the single z9 tile fits.
Across all four tiles ICON-EU lacks one of two chunks per wind height and
one of two per field. WRF-NZ covers all four per height but lacks two of
four per field. These are potential gaps before checking a run's masks,
actual field levels and valid cells. The byte table excludes extra weather.

A standalone pin defaults to z11 and can request native wind. A plain area
packs none. For a saved launch at each centre, the ±0.06° detail box
(longitude scaled as above) holds all native wind chunks for that tile's
289 samples, one for ICON-EU and two for WRF-NZ (`tilesForSamples`, side 16).
This does not extend to arbitrary pins. Match the map and pin to the same
hour, wind stride and terrain level. A fallback overview can change values.
A pin matching an already refined map needs its cached children. Offline,
offer base resolution only where all required inputs are present.

<details>
<summary>Repeat the measured GETs using the frozen union above</summary>

These two rectangles per area contain only stored tiles. Verify each manifest
before reading the rectangles. A flat parent needs no bytes. An unbuilt
parent or a failed read leaves a gap.

```sh
python3 - <<'PY'
from hashlib import sha256
from subprocess import check_output
from zlib import decompress
base = 'https://windy-av-api-production.jdorrance.workers.dev/v1/terrain/ridge/'
for build, digest, boxes in [
    ('ridge-v2-fa356a37-20261219T0000Z','8f6c54fb270778e0',[(529,361,6),(989,653,6)]),
    ('ridge-v3-fa356a37-20261220T164631Z','83e43389d2e4532e',[(1061,726,6),(1981,1309,5)])
]:
    def get(path):
        return check_output(['curl','-fsS','--max-time','15','--max-filesize','1048576',
                             '-H','Accept-Encoding: identity',base+build+'/'+path])
    index = get('manifest')
    assert sha256(index).hexdigest().startswith(digest)
    z = index[17]
    bits = decompress(index[32:],-15)
    for x0,y0,size in boxes:
        total = len(index)
        for x in range(x0,x0+size):
            for y in range(y0,y0+size):
                i = (y*2**z+x)//8
                assert bits[i] & bits[i+len(bits)//2] & (1 << (x%8))
                tile = get(f'{z}/{x}/{y}')
                assert tile[:4]==b'AVRG'
                total += len(tile)
        print(build,x0,y0,1+size**2,total)
PY
```

</details>
