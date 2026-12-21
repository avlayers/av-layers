# GFS coastal surface fluxes

At Karioitahi offshore, land donors supplied 59% of the weight. Keeping only
water donors cut sensible heating by 201 W/m². At Torrey Pines a land filter
would have removed both donors ([#1421](https://github.com/avlayers/av-layers/issues/1421)).

## Daylight sample

NOAA GFS 20 December 2026 12 UTC. Fluxes are **sensible / latent** in W/m².
The [configured probes](../../packages/contracts/config/models.json) and Denver
control (39.71, −104.91) snap to the nearest 0.025° cell. Heights are
[Copernicus GLO-90](../../THIRD_PARTY_NOTICES.txt) sample centres in metres.
Target class comes from site location. Karioitahi is the only water target.

| Site | Cell lat, lon | Height | Hour ending UTC | Water weight | Current | Same surface | Change |
| --- | --- | ---: | --- | ---: | ---: | ---: | ---: |
| Torrey Pines | 32.925, −117.250 | 18.375 | 20 Dec 21 | 100% | 94.2 / 51.9 | unavailable | — |
| Big Sur | 36.275, −121.800 | 284.254 | 20 Dec 21 | 24% | 73.2 / 51.7 | 91.6 / 40.2 | +18.4 / −11.5 |
| Karioitahi | −37.300, 174.650 | 0 | 21 Dec 01 | 41% | 251.5 / 248.1 | 50.3 / 219.4 | −201.2 / −28.6 |
| Denver | 39.700, −104.900 | 1662.215 | 20 Dec 21 | 0% | −4.6 / 13.5 | −4.6 / 13.5 | 0 / 0 |

The [terrain column](../../packages/forecast/src/terrain-column.ts) uses ground
weights. For these heights, multiply bilinear weight by
`min(1, 1 − (HGT − height)/1000)` and normalize. For the diagnostic, renormalize
over donors matching the target. All sampled fields were present. The replay
assumes valid atmospheric profiles and stops at the flux inputs.

**Next step for [#336](https://github.com/avlayers/av-layers/issues/336)**.
Compare both inputs against paired coastal land and buoy observations over
multiple sea-breeze cycles. Track error by wind direction and missing matches
separately. A single cycle shows sensitivity but cannot resolve true bias,
including real advection across the shoreline. Keep the current method pending
observations and a fine shoreline mask.

Each LAND read cost one 32,036-byte range after the inventory. Allow one per
frame until reuse is verified. Across 1,038,240 native cells the decoded field
needs 4,152,960 bytes as Float32, 1,038,240 as bytes or 129,780 as bits for
complete binary data. These sizes exclude decoding scratch and the fine mask.

<details>
<summary>Frozen donors in site order</summary>

LAND 1 means land. Zero-weight neighbours are omitted. For f009, subtract twice
the 6–8 h mean from three times the 6–9 h mean. f013 already spans 12–13 h.

| Lat, lon | Bilinear | Ground | LAND | HGT m | Sensible | Latent |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| 33, −117.25 | 0.70 | 0.69156 | 0 | 66.299 | 96.394 | 52.811 |
| 32.75, −117.25 | 0.30 | 0.30844 | 0 | 27.579 | 89.394 | 49.811 |
| 36.5, −122 | 0.02 | 0.02441 | 0 | 1.979 | 33.394 | 144.811 |
| 36.5, −121.75 | 0.08 | 0.08695 | 1 | 393.819 | 139.394 | 112.811 |
| 36.25, −122 | 0.18 | 0.21971 | 0 | 0.059 | 14.394 | 80.811 |
| 36.25, −121.75 | 0.72 | 0.66893 | 1 | 523.099 | 85.394 | 30.811 |
| −37.25, 174.5 | 0.32 | 0.33033 | 0 | 3.099 | 54.752 | 221.240 |
| −37.25, 174.75 | 0.48 | 0.47005 | 1 | 54.299 | 428.752 | 269.240 |
| −37.5, 174.5 | 0.08 | 0.08282 | 0 | 0.219 | 32.752 | 212.240 |
| −37.5, 174.75 | 0.12 | 0.11680 | 1 | 60.059 | 249.752 | 264.240 |
| 39.75, −105 | 0.48 | 0.50171 | 1 | 1633.499 | −10.606 | −0.189 |
| 39.75, −104.75 | 0.32 | 0.33021 | 1 | 1674.939 | 7.394 | 23.811 |
| 39.5, −105 | 0.12 | 0.10212 | 1 | 1848.059 | −11.606 | 37.811 |
| 39.5, −104.75 | 0.08 | 0.06596 | 1 | 1873.339 | −7.606 | 28.811 |

</details>

<details>
<summary>Recheck the ten messages from the repository root after pnpm install</summary>

GLO-90 objects use `https://copernicus-dem-90m.s3.amazonaws.com/{name}/{name}.tif`
with name `Copernicus_DSM_COG_30_{tile}_00_DEM`. Zero-based pixels and ETags:

| Tile | Column, row | ETag |
| --- | --- | --- |
| N32_00_W118 | 900, 90 | 9174d882b72d6b0b8045b34fe31580b1 |
| N36_00_W122 | 240, 870 | e61271aafe6ed64dc6a9b9d9b4a9e4d0 |
| S38_00_E174 | 780, 360 | 29dd11897a2091ea9203f78e4633ec83 |
| N39_00_W105 | 120, 360 | c08ea8ad76f2b41c5d7cdd572b1d4b63 |

GFS rows run north to south from 90°N. Columns run east from 0°.
These are source offsets before rotating to the configured −180° origin.
The script prints SHA-256 prefixes and donor values in table order.

```sh
(cd apps/batch && node --input-type=module <<'JS'
import { parseFields, sampleFieldValuesAsync } from '@azohra/meteo.grib'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
const read = (...args) => execFileSync('curl', ['-fsS','--max-filesize','1000000',...args])
for (const h of [8,9,13]) {
  const url = 'https://noaa-gfs-bdp-pds.s3.amazonaws.com/gfs.20261220/12/atmos/gfs.t12z.pgrb2.0p25.f'+String(h).padStart(3,'0')
  const index = read(url+'.idx').toString().split('\n').map(s => s.split(':'))
  const ids = h===13 ? [733658,733659,735098,735099] :
    [329291,330731,309112,309113,310552,310553,290460,290461,291900,291901]
  for (const [i,[,start,,key,level]] of index.entries()) {
    if (level!=='surface' || !['SHTFL','LHTFL',...(h===8 ? [] : ['HGT','LAND'])].includes(key)) continue
    const end = Number(index[i+1][1])-1
    const bytes = read('--range',start+'-'+end,url)
    if (bytes.length!==end-start+1) throw Error(key)
    const {values,missingMask} = await sampleFieldValuesAsync(parseFields(bytes)[0],ids)
    if (missingMask?.some(Boolean) || !values.every(Number.isFinite)) throw Error(key)
    console.log(h,key,createHash('sha256').update(bytes).digest('hex').slice(0,16),...values)
  }
}
JS
)
```

```text
8 LHTFL 44be3dd7b730c5ba
8 SHTFL c2631e220748f6bc
9 HGT 80b47bcae6252b15
9 LHTFL b0f5e211dff9f14b
9 SHTFL 34f60234b2b3f66e
9 LAND 28fd594d9e559717
13 HGT a7911da73c2cb7cc
13 LHTFL 11764491c1486bbb
13 SHTFL 441c44fd8a716898
13 LAND cfddd98a29b7a07a
```

</details>
