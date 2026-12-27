# Generated reference

Generated from the source files linked below. After editing them, run:

```sh
pnpm docs:generate
```

`pnpm docs:check` checks generated files and local Markdown file targets.

## Batch CLI

Invoke `pnpm exec node --import tsx apps/batch/src/cli.ts COMMAND` with the options below. See [development](development.md) for local usage and [operations](operations.md) for GitHub workflows.

Source: [command definitions](../apps/batch/src/commands.ts), consumed by [CLI](../apps/batch/src/cli.ts).

- `build`: `--model <string>`, `--out <string>`, `--cycle <string>`, `--cache-dir <string>`, `--source-store-dir <string>`, `--terrain-catalog-ref <string>`, `--terrain-store-dir <string>`.
- `capacity`: `--model <string>`, `--cadence-hours <string>`, `--retention-days <string>`.
- `input-proof`: `--model <string>`, `--cycle <string>`, `--cache-dir <string>`, `--source-store-dir <string>`, `--hour <string> (repeatable)`.
- `sweep-series`: `--model <string>`, `--dry-run`, `--grace-minutes <string>`.
- `validate`: `--manifest <string>`, `--receipts-only`.

## Terrain CLI

Run `pnpm terrain COMMAND`. `--out` is required. See the [terrain guide](../apps/batch/src/terrain/README.md).

Source: [terrain commands](../apps/batch/src/terrain/cli.ts).

- `inventory`: `--store-dir <string>`, `--out <string>`.
- `sync`: `--store-dir <string>`, `--out <string>`, `--inventory <string>`, `--shard <string>`, `--shards <string>`, `--concurrency <string>`.
- `finalize`: `--store-dir <string>`, `--out <string>`, `--inventory <string>`.
- `prepare-model`: `--store-dir <string>`, `--out <string>`, `--catalog-ref <string>`, `--model <string>`, `--source-cache-dir <string>`.
- `inspect`: `--store-dir <string>`, `--out <string>`, `--catalog-ref <string>`, `--bounds <string>`.

Terrain reader limits ([source](../apps/batch/src/terrain/reader.ts)):

- `maxCachedPixels`: `8000000`.
- `maxDecodedPixels`: `64000000`.
- `maxOpenTiles`: `8`.
- `maxOutputPixels`: `4000000`.
- `maxRangeBytes`: `8388608`.
- `maxReadBytes`: `268435456`.

## Configured models

Source: [model settings](../packages/contracts/config/models.json). See [deployments](operations.md#deployments) for live applications and runs.

Forecast trigger budget: 84 shard jobs; default workers 3.

### WRF Caucasus (av-wrf-soaring)

- Public model ID: `av-wrf`; model family: `wrf`; source configuration: `av-wrf-pilot-v1`; domain: `pilot`.
- Attribution: av-wrf · WRF-ARW / ICON-EU · Aviation Forecast Layers.
- Grid: `lambert-conformal`; 204 columns × 174 rows; spherical Earth radius 6370000 m; periodic longitude: false.
- Terrain subdivision factor: `1`; fine grid: 204 columns × 174 rows.
- Bounds [west, south, east, north]: `[40.78698,37.812119,48.21302,42.534384]`.
- Coverage: `av-wrf-pilot-land-v1`. Land and 50 km coastal buffer within the configured av-wrf Lambert domain; Russia excluded.
- Native tile zoom: 0–10.
- Execution: 24 target shards; at most 24 simultaneous shard jobs; worker ceiling 3; 1 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 40.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`.
- `precip-rate` definition: `av-wrf-precip-mm-hr-window-rate-v1`.
- `cape-jkg` definition: `av-wrf-afwa-mucape-max-theta-e-pressure-gt-500hpa-v1`.
- `cloud-cover-total` definition: `av-wrf-cloud-total-pct-v1`.
- `cloud-cover-low` definition: `av-wrf-ecmwf-sigma-ge-0p8-max-random-overlap-v1`.
- Publication timing: cycle age at most 36 hours; remaining horizon at least 36 hours.
- Monitoring: environments `production`; cycle age at most 36 hours; remaining horizon at least 36 hours.

### GFS (gfs-soaring)

- Public model ID: `gfs`; model family: `gfs`; source configuration: `noaa-gfs-0p25`; domain: `global`.
- Attribution: NOAA GFS · Aviation Forecast Layers.
- Grid: `regular-latlon`; 1440 columns × 721 rows; spherical Earth radius 6371229 m; periodic longitude: true.
- Terrain subdivision factor: `10`; fine grid: 14400 columns × 7201 rows.
- Bounds [west, south, east, north]: `[-180,-55,180,65]`.
- Coverage: `soaring-land-v2`. Land and coastal buffer between 55°S and 65°N; Russia, China, Greenland, Antarctica and Africa excluded, except South Africa, Namibia, Botswana, Lesotho, eSwatini, Zimbabwe, Kenya, Tanzania, Morocco, Western Sahara and Tunisia.
- Native tile zoom: 0–9.
- Execution: 80 target shards; at most 40 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,75,78,81,84,87,90,93,96,99,102,105,108,111,114,117,120,123,126,129,132,135,138,141,144,147,150,153,156,159,162,165,168]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Frames after the map prefix (32 of 104) build 4 per shard.
- Source interval changes at hour 75 to 3 hours.
- Vertical coordinate: `isobaric`; maximum levels: 21.
- Calculation methods: `supported-terrain-column-1p2-v4`, `trailing-precipitation-rate-v2`, `native-soaring-v3`, `native-cloud-v3`, `native-surface-v1`, `native-wind-v3`, `native-convergence-v4`, `native-star-rating-v19`, `native-storm-level-v2`, `native-cloud-bands-v1`, `native-visibility-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressureLevelsHpa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `capeMostUnstableJkg`, `cloudMidPct`, `cloudHighPct`, `visibilityM`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `cloud-cover-mid`, `cloud-cover-high`, `visibility`.
- `precip-rate` definition: `noaa-gfs-apcp-interval-mean-v1`.
- `cape-jkg` definition: `noaa-gfs-surface-cape-v1`.
- `cloud-cover-total` definition: `noaa-gfs-tcdc-total-v1`.
- `cloud-cover-low` definition: `noaa-gfs-lcdc-low-v1`.
- `cloud-cover-mid` definition: `noaa-gfs-mcdc-mid-v1`.
- `cloud-cover-high` definition: `noaa-gfs-hcdc-high-v1`.
- `visibility` definition: `noaa-gfs-vis-surface-v1`.
- Publication timing: cycle age at most 18 hours; remaining horizon at least 48 hours.
- Monitoring: environments `staging`, `production`; cycle age at most 18 hours; remaining horizon at least 48 hours.

### HRDPS (hrdps-continental-soaring)

- Public model ID: `hrdps`; model family: `gem`; source configuration: `eccc-hrdps-continental-2p5km`; domain: `canada-continental`.
- Attribution: ECCC HRDPS (ECCC Data Servers End-use Licence) · Aviation Forecast Layers.
- Grid: `rotated-latlon`; 2540 columns × 1290 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `2`; fine grid: 5079 columns × 2579 rows.
- Bounds [west, south, east, north]: `[-151,27,-52,65]`.
- Coverage: `hrdps-continental-land-v1`. Land and 50 km coastal buffer within the operational ECCC HRDPS 2.5 km Continental rotated lat-lon grid south of 65°N, including adjacent US coverage; Greenland excluded.
- Native tile zoom: 0–10.
- Execution: 48 target shards; at most 32 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 48; native samples and profiles retain the full selected axis.
- Vertical coordinate: `isobaric`; maximum levels: 18.
- Calculation methods: `supported-terrain-column-1p2-v4`, `trailing-precipitation-rate-v2`, `native-soaring-v3`, `native-cloud-v3`, `native-surface-v1`, `native-wind-v3`, `native-star-rating-v19`, `native-storm-level-v2`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressureLevelsHpa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `star-rating`, `star-rating-reason`, `storm-level`.
- `precip-rate` definition: `eccc-hrdps-apcp-accum1h-v1`.
- `cape-jkg` definition: `eccc-hrdps-surface-cape-v1`.
- `cloud-cover-total` definition: `eccc-hrdps-tcdc-total-v1`.
- Publication timing: cycle age at most 12 hours; remaining horizon at least 36 hours.
- Monitoring: environments `staging`, `production`; cycle age at most 12 hours; remaining horizon at least 36 hours.

### ICON (icon-soaring)

- Public model ID: `icon`; model family: `icon`; source configuration: `dwd-icon-global-r03b07`; domain: `new-zealand`.
- Attribution: DWD ICON (CC BY 4.0) · Aviation Forecast Layers.
- Grid: `regular-latlon`; 105 columns × 113 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `10`; fine grid: 1041 columns × 1121 rows.
- Bounds [west, south, east, north]: `[166,-48,179,-34]`.
- Coverage: `icon-nz-land-v1`. Land and 50 km coastal buffer of New Zealand's main islands on a 0.125° grid (166°E–179°E, 48°S–34°S) mapped from the DWD ICON global mesh.
- Native tile zoom: 0–10.
- Execution: 72 target shards; at most 16 simultaneous shard jobs; worker ceiling 3; 2 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 30.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`, `native-cloud-bands-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `cloudMidPct`, `cloudHighPct`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `cloud-cover-mid`, `cloud-cover-high`.
- `precip-rate` definition: `dwd-icon-tot-prec-interval-mean-v1`.
- `cape-jkg` definition: `dwd-icon-cape-ml-v1`.
- `cloud-cover-total` definition: `dwd-icon-clct-v1`.
- `cloud-cover-low` definition: `dwd-icon-clcl-v1`.
- `cloud-cover-mid` definition: `dwd-icon-clcm-v1`.
- `cloud-cover-high` definition: `dwd-icon-clch-v1`.
- Publication timing: cycle age at most 30 hours; remaining horizon at least 42 hours.
- Monitoring: environments `production`; cycle age at most 30 hours; remaining horizon at least 42 hours.

### ICON-CH1 (icon-ch1-soaring)

- Public model ID: `icon-ch1`; model family: `icon`; source configuration: `meteoswiss-icon-ch1-regular-0p01`; domain: `alps`.
- Attribution: ICON-CH1 (CC BY 4.0) · Source: MeteoSwiss · Aviation Forecast Layers.
- Grid: `regular-latlon`; 1566 columns × 733 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `1`; fine grid: 1566 columns × 733 rows.
- Bounds [west, south, east, north]: `[0.8,42.63,16.45,49.95]`.
- Coverage: `icon-ch1-land-v1`. Land and 50 km coastal buffer inside the MeteoSwiss ICON-CH1 domain, regridded to a regular lat-lon rectangle 20 km inside its rim (0.8°E–16.45°E, 42.63°N–49.95°N).
- Native tile zoom: 0–10.
- Execution: 33 target shards; at most 24 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 33; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 37.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`, `native-cloud-bands-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `cloudMidPct`, `cloudHighPct`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `cloud-cover-mid`, `cloud-cover-high`.
- `precip-rate` definition: `meteoswiss-icon-ch1-tot-prec-interval-mean-v1`.
- `cape-jkg` definition: `meteoswiss-icon-ch1-cape-ml-v1`.
- `cloud-cover-total` definition: `meteoswiss-icon-ch1-clct-v1`.
- `cloud-cover-low` definition: `meteoswiss-icon-ch1-clcl-v1`.
- `cloud-cover-mid` definition: `meteoswiss-icon-ch1-clcm-v1`.
- `cloud-cover-high` definition: `meteoswiss-icon-ch1-clch-v1`.
- Publication timing: cycle age at most 13 hours; remaining horizon at least 20 hours.
- Monitoring: environments `production`; cycle age at most 13 hours; remaining horizon at least 20 hours.

### ICON-CH2 (icon-ch2-soaring)

- Public model ID: `icon-ch2`; model family: `icon`; source configuration: `meteoswiss-icon-ch2-regular-0p02`; domain: `alps`.
- Attribution: ICON-CH2 (CC BY 4.0) · Source: MeteoSwiss · Aviation Forecast Layers.
- Grid: `regular-latlon`; 753 columns × 346 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `2`; fine grid: 1505 columns × 691 rows.
- Bounds [west, south, east, north]: `[1.08,42.86,16.12,49.76]`.
- Coverage: `icon-ch2-land-v1`. Land and 50 km coastal buffer inside the MeteoSwiss ICON-CH2 domain, regridded to a regular lat-lon rectangle 40 km inside its rim (1.08°E–16.12°E, 42.86°N–49.76°N).
- Native tile zoom: 0–10.
- Execution: 76 target shards; at most 24 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,75,78,81,84,87,90,93,96,99,102,105,108,111,114,117,120]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Frames after the map prefix (16 of 88) build 4 per shard.
- Vertical coordinate: `model-levels`; maximum levels: 37.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`, `native-cloud-bands-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `cloudMidPct`, `cloudHighPct`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `cloud-cover-mid`, `cloud-cover-high`.
- `precip-rate` definition: `meteoswiss-icon-ch2-tot-prec-interval-mean-v1`.
- `cape-jkg` definition: `meteoswiss-icon-ch2-cape-ml-v1`.
- `cloud-cover-total` definition: `meteoswiss-icon-ch2-clct-v1`.
- `cloud-cover-low` definition: `meteoswiss-icon-ch2-clcl-v1`.
- `cloud-cover-mid` definition: `meteoswiss-icon-ch2-clcm-v1`.
- `cloud-cover-high` definition: `meteoswiss-icon-ch2-clch-v1`.
- Publication timing: cycle age at most 13 hours; remaining horizon at least 59 hours.
- Monitoring: environments `production`; cycle age at most 13 hours; remaining horizon at least 59 hours.

### ICON-EU (icon-eu-soaring)

- Public model ID: `icon-eu`; model family: `icon`; source configuration: `dwd-icon-eu-regular-0p0625`; domain: `europe`.
- Attribution: DWD ICON-EU (CC BY 4.0) · Aviation Forecast Layers.
- Grid: `regular-latlon`; 1377 columns × 657 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `5`; fine grid: 6881 columns × 3281 rows.
- Bounds [west, south, east, north]: `[-23.5,29.5,62.5,70.5]`.
- Coverage: `icon-eu-land-v1`. Land and 50 km coastal buffer across the DWD ICON-EU regridded regular-lat-lon domain (23.5°W–62.5°E, 29.5°N–70.5°N); Russia, China, Greenland, Antarctica and Africa excluded.
- Native tile zoom: 0–10.
- Execution: 72 target shards; at most 40 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 30.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`, `native-cloud-bands-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `cloudMidPct`, `cloudHighPct`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `cloud-cover-mid`, `cloud-cover-high`.
- `precip-rate` definition: `dwd-icon-eu-tot-prec-interval-mean-v1`.
- `cape-jkg` definition: `dwd-icon-eu-cape-ml-v1`.
- `cloud-cover-total` definition: `dwd-icon-eu-clct-v1`.
- `cloud-cover-low` definition: `dwd-icon-eu-clcl-v1`.
- `cloud-cover-mid` definition: `dwd-icon-eu-clcm-v1`.
- `cloud-cover-high` definition: `dwd-icon-eu-clch-v1`.
- Publication timing: cycle age at most 18 hours; remaining horizon at least 48 hours.
- Monitoring: environments `staging`, `production`; cycle age at most 18 hours; remaining horizon at least 48 hours.

### RRFS (rrfs-conus-soaring)

- Public model ID: `rrfs`; model family: `rrfs`; source configuration: `noaa-rrfs-conus-3km`; domain: `conus`.
- Attribution: NOAA RRFS · Aviation Forecast Layers.
- Grid: `lambert-conformal`; 1799 columns × 1059 rows; spherical Earth radius 6371229 m; periodic longitude: false.
- Terrain subdivision factor: `2`; fine grid: 3597 columns × 2117 rows.
- Bounds [west, south, east, north]: `[-134.121428,21.122192,-60.891244,52.628704]`.
- Coverage: `rrfs-conus-land-v1`. Land and 50 km coastal buffer within the operational 3 km CONUS Lambert grid, including adjacent Canadian and Mexican coverage.
- Native tile zoom: 0–10.
- Execution: 28 target shards; at most 28 simultaneous shard jobs; worker ceiling 3; 4 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72,73,74,75,76,77,78,79,80,81,82,83,84]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 84; native samples and profiles retain the full selected axis.
- Vertical coordinate: `isobaric`; maximum levels: 25.
- Calculation methods: `supported-terrain-column-1p2-v4`, `trailing-precipitation-rate-v2`, `native-soaring-v3`, `native-cloud-v3`, `native-surface-v1`, `native-wind-v3`, `native-convergence-v4`, `native-star-rating-v19`, `native-storm-level-v2`, `native-visibility-v1`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressureLevelsHpa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`, `capeMostUnstableJkg`, `lightningThreat`, `visibilityM`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`, `visibility`.
- `precip-rate` definition: `noaa-rrfs-apcp-preceding-hour-v1`.
- `cape-jkg` definition: `noaa-rrfs-surface-cape-v1`.
- `cloud-cover-total` definition: `noaa-rrfs-tcdc-total-v1`.
- `cloud-cover-low` definition: `noaa-rrfs-lcdc-low-v1`.
- `visibility` definition: `noaa-rrfs-vis-surface-v1`.
- Publication timing: cycle age at most 12 hours; remaining horizon at least 48 hours.
- Monitoring: environments `staging`, `production`; cycle age at most 12 hours; remaining horizon at least 48 hours.

### WRF-NZ Alps (wrf-nz-alps-1p5km-soaring)

- Public model ID: `wrf-nz-alps-1p5km`; model family: `wrf`; source configuration: `nz-alps-1p5km-v1`; domain: `nz-alps-1p5km-v1`.
- Attribution: av-wrf · WRF-ARW / DWD ICON (CC BY 4.0) · Aviation Forecast Layers.
- Grid: `lambert-conformal`; 267 columns × 204 rows; spherical Earth radius 6370000 m; periodic longitude: false.
- Terrain subdivision factor: `1`; fine grid: 267 columns × 204 rows.
- Bounds [west, south, east, north]: `[166.600325,-45.726658,171.759675,-42.946277]`.
- Coverage: `wrf-nz-alps-1p5km-land`. Land and 50 km coastal buffer within the central Southern Alps 1.5 km Lambert domain.
- Native tile zoom: 0–10.
- Execution: 36 target shards; at most 12 simultaneous shard jobs; worker ceiling 3; 1 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 40.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`.
- `precip-rate` definition: `av-wrf-precip-mm-hr-window-rate-v1`.
- `cape-jkg` definition: `av-wrf-afwa-mucape-max-theta-e-pressure-gt-500hpa-v1`.
- `cloud-cover-total` definition: `av-wrf-cloud-total-pct-v1`.
- `cloud-cover-low` definition: `av-wrf-ecmwf-sigma-ge-0p8-max-random-overlap-v1`.
- Publication timing: cycle age at most 18 hours; remaining horizon at least 30 hours.
- Monitoring: environments `production`; cycle age at most 42 hours; remaining horizon at least 6 hours.

### WRF-NOVA (wrf-va-1km-soaring)

- Public model ID: `wrf-va-1km`; model family: `wrf`; source configuration: `va-1km-v1`; domain: `va-1km-v1`.
- Attribution: av-wrf · WRF-ARW / NOAA RRFS · Aviation Forecast Layers.
- Grid: `lambert-conformal`; 156 columns × 114 rows; spherical Earth radius 6370000 m; periodic longitude: false.
- Terrain subdivision factor: `1`; fine grid: 156 columns × 114 rows.
- Bounds [west, south, east, north]: `[-79.405534,38.183827,-77.594466,39.212755]`.
- Coverage: `wrf-va-1km-land`. Land and 50 km coastal buffer within the northern Virginia 1 km Lambert domain.
- Native tile zoom: 0–10.
- Execution: 36 target shards; at most 18 simultaneous shard jobs; worker ceiling 3; 1 expected runs per day.
- Candidate forecast lead hours: `[1,2,3,4,5,6,7,8,9,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,60,61,62,63,64,65,66,67,68,69,70,71,72]`; interval: 1 h; frame policy: `all-hours`.
- Map prefix ends at forecast hour 72; native samples and profiles retain the full selected axis.
- Vertical coordinate: `model-levels`; maximum levels: 40.
- Calculation methods: `supported-terrain-column-1p2-model-levels-v4`, `trailing-precipitation-rate-v2`, `native-soaring-model-levels-v3`, `native-cloud-model-levels-v3`, `native-surface-model-levels-v1`, `native-wind-model-levels-v3`, `native-convergence-model-levels-v4`, `native-star-rating-model-levels-v19`, `native-storm-level-v2`.
- Required calculation inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`, `precipitationMmPerHour`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `omegaPaS`.
- Layers: `usable-lift-msl`, `usable-lift-agl`, `precip-rate`, `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`, `surface-lcl-msl`, `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`, `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`, `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `star-rating`, `star-rating-reason`, `bl-w`, `storm-level`.
- `precip-rate` definition: `av-wrf-precip-mm-hr-window-rate-v1`.
- `cape-jkg` definition: `av-wrf-afwa-mucape-max-theta-e-pressure-gt-500hpa-v1`.
- `cloud-cover-total` definition: `av-wrf-cloud-total-pct-v1`.
- `cloud-cover-low` definition: `av-wrf-ecmwf-sigma-ge-0p8-max-random-overlap-v1`.
- Publication timing: cycle age at most 12 hours; remaining horizon at least 24 hours.
- Monitoring: environments `production`; cycle age at most 30 hours; remaining horizon at least 6 hours.

## Scalar quantities and units

These [base layers](../packages/contracts/src/layers.ts) describe native quantities. [Whole-domain manifests](../packages/contracts/src/descriptors.ts) use the terrain-column method for both lift layers and measure AGL above the prepared terrain. See [the data guide](data.md).

### Convergence · BL up/down (experimental) (bl-convergence)

- Kind: `scalar`; quantity: `boundary-layer-unexplained-upward-air-velocity`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-convergence-v4`; delivery: `samples-only`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Boundary-layer mean eastward wind (bl-mean-wind-u)

- Kind: `scalar`; quantity: `eastward-wind`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-wind-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Boundary-layer mean northward wind (bl-mean-wind-v)

- Kind: `scalar`; quantity: `northward-wind`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-wind-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Terrain- and wave-forced BL up/down (bl-terrain-w)

- Kind: `scalar`; quantity: `boundary-layer-explained-upward-air-velocity`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-convergence-v4`; delivery: `samples-only`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### All BL up/down, terrain flow and wave included (bl-w)

- Kind: `scalar`; quantity: `boundary-layer-mean-upward-air-velocity`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-convergence-v4`; delivery: `samples-only`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### 10 m wind convergence (bl-wind-convergence)

- Kind: `scalar`; quantity: `10m-wind-convergence`; units: `1/s`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-convergence-v4`; delivery: `samples-only`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### CAPE (cape-jkg)

- Kind: `scalar`; quantity: `convective-available-potential-energy`; units: `J/kg`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### High cloud cover (cloud-cover-high)

- Kind: `scalar`; quantity: `cloud-cover-high`; units: `%`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-cloud-bands-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Low cloud cover (cloud-cover-low)

- Kind: `scalar`; quantity: `cloud-cover-low`; units: `%`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Middle cloud cover (cloud-cover-mid)

- Kind: `scalar`; quantity: `cloud-cover-mid`; units: `%`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-cloud-bands-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Total cloud cover (cloud-cover-total)

- Kind: `scalar`; quantity: `cloud-cover-total`; units: `%`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Latent heat flux (latent-heat-flux)

- Kind: `scalar`; quantity: `upward-latent-heat-flux`; units: `W/m2`.
- Vertical reference: `surface`; time support: `interval-mean`.
- Method: `native-soaring-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Mean sea-level pressure (mslp-hpa)

- Kind: `scalar`; quantity: `air-pressure`; units: `hPa`.
- Vertical reference: `MSL`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Boundary-layer height (pbl-height-agl)

- Kind: `scalar`; quantity: `boundary-layer-height`; units: `m AGL`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-soaring-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Precipitation rate (precip-rate)

- Kind: `scalar`; quantity: `precipitation-rate`; units: `mm/h`.
- Vertical reference: `surface`; time support: `interval-mean`.
- Method: `trailing-precipitation-rate-v2`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Sensible heat flux (sensible-heat-flux)

- Kind: `scalar`; quantity: `upward-sensible-heat-flux`; units: `W/m2`.
- Vertical reference: `surface`; time support: `interval-mean`.
- Method: `native-soaring-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Surface dewpoint (sfc-dewpoint-c)

- Kind: `scalar`; quantity: `dew-point-temperature`; units: `degC`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Surface temperature (sfc-temp-c)

- Kind: `scalar`; quantity: `air-temperature`; units: `degC`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-surface-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Star rating (experimental) (star-rating)

- Kind: `scalar`; quantity: `paraglider-thermal-star-rating`; units: `stars`.
- Vertical reference: `surface`; time support: `interval-flux-endpoint-profile`.
- Method: `native-star-rating-v19`; delivery: `samples-only`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Star rating reason (star-rating-reason)

- Kind: `scalar`; quantity: `paraglider-thermal-star-rating-reason`; units: `code`.
- Vertical reference: `surface`; time support: `interval-flux-endpoint-profile`.
- Method: `native-star-rating-v19`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Storm level (storm-level)

- Kind: `scalar`; quantity: `storm-level`; units: `code`.
- Vertical reference: `surface`; time support: `interval-mean`.
- Method: `native-storm-level-v2`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Surface LCL (surface-lcl-msl)

- Kind: `scalar`; quantity: `lifting-condensation-level`; units: `m MSL`.
- Vertical reference: `MSL`; time support: `valid-time`.
- Method: `native-cloud-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Thermal top (thermal-top-msl)

- Kind: `scalar`; quantity: `thermal-top`; units: `m MSL`.
- Vertical reference: `MSL`; time support: `interval-flux-endpoint-profile`.
- Method: `native-soaring-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: true.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Thermal velocity (thermal-velocity)

- Kind: `scalar`; quantity: `thermal-velocity`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `interval-flux-endpoint-profile`.
- Method: `native-soaring-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: true.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Usable lift depth (model AGL) (usable-lift-agl)

- Kind: `scalar`; quantity: `usable-lift-top`; units: `m AGL`.
- Vertical reference: `model-AGL`; time support: `interval-flux-endpoint-profile`.
- Method: `dry-lenschow-1p2-v2`; delivery: `samples-only`; palette: `lift`.
- Supports no-lift status: true; public no-lift value: `0`; supports lift flags: true.
- Zero on no-lift interpolation: true; hide nonpositive rendered values: true.

### Usable lift top (MSL) (usable-lift-msl)

- Kind: `scalar`; quantity: `usable-lift-top`; units: `m MSL`.
- Vertical reference: `MSL`; time support: `interval-flux-endpoint-profile`.
- Method: `dry-lenschow-1p2-v2`; delivery: `samples-only`; palette: `lift`.
- Supports no-lift status: true; public no-lift value: `null`; supports lift flags: true.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### Visibility (visibility)

- Kind: `scalar`; quantity: `visibility`; units: `m`.
- Vertical reference: `surface`; time support: `valid-time`.
- Method: `native-visibility-v1`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### 10 m eastward wind (wind-10m-u)

- Kind: `scalar`; quantity: `eastward-wind`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-wind-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### 10 m northward wind (wind-10m-v)

- Kind: `scalar`; quantity: `northward-wind`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-wind-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

### 10 m wind gust (wind-gust-10m)

- Kind: `scalar`; quantity: `wind-gust`; units: `m/s`.
- Vertical reference: `model-AGL`; time support: `valid-time`.
- Method: `native-wind-v3`; delivery: `samples-only`.
- Supports no-lift status: false; public no-lift value: `null`; supports lift flags: false.
- Zero on no-lift interpolation: false; hide nonpositive rendered values: false.

## Status and support encodings

Public sample statuses: `valid`, `no-usable-lift`, `unavailable`, `outside-domain`, `not-evaluated`, `hazard`.

Packed status and support bitmasks from [layer definitions](../packages/contracts/src/layers.ts):

- `STATUS_MASK`: `3`.
- `STATUS_NO_LIFT`: `1`.
- `STATUS_OUTSIDE`: `3`.
- `STATUS_UNAVAILABLE`: `2`.
- `STATUS_VALID`: `0`.
- `SUPPORT_CLOUD_CAPPED`: `128`.
- `SUPPORT_CUMULUS`: `32`.
- `SUPPORT_MASK`: `252`.
- `SUPPORT_OVERDEVELOPED`: `64`.
- `SUPPORT_PARCEL_CROSSING`: `4`.
- `SUPPORT_PBL_CLOSURE`: `16`.
- `SUPPORT_PROFILE_TOP`: `8`.

## Methods and normalized inputs

Source: [method definitions](../packages/contracts/src/methods.ts). See [science](science.md) and [extensions](extensions.md).

### dry-lenschow-1p2-model-levels-v2

- Outputs: `usable-lift-msl`, `usable-lift-agl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`.
- Spatial support: `column`.

Parameters:

- `crossingEpsilonMultiplier`: `8`.
- `crossingFloat32UnitRoundoff`: `5.960464477539063e-8`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `gribQuantizationRelativeHumidityLimit`: `1.05`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumBisectionIterations`: `60`.
- `maximumProfileGapM`: `1000`.
- `maximumProfileTemperatureC`: `60`.
- `maximumSurfacePressureHpa`: `1100`.
- `maximumSurfaceTemperatureC`: `60`.
- `minimumProfileTemperatureC`: `-120`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumSurfacePressureHpa`: `100`.
- `minimumSurfaceTemperatureC`: `-100`.
- `minimumThermalVelocityMps`: `0`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationRelativeTolerance`: `0.000001`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `sinkRateMps`: `1.2`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- Dry parcel calculation; no moist parcel or cloud treatment.
- Clamps normalized surface humidity up to gribQuantizationRelativeHumidityLimit times saturation vapor pressure to saturation.
- Evaluated only for cells in daylight across the trailing flux interval or valid time (solar elevation above minimumSolarElevationDeg); nighttime cells emit no-lift without column evaluation.
- Interval-mean surface fluxes are paired with the endpoint profile, and usable lift requires Lenschow updraft velocity to exceed sinkRateMps (and w* above minimumThermalVelocityMps).
- A stable first resolved level uses a bounded lapse-rate extrapolation to ground; nonpositive surface excess gives zero depth.
- A profile without a resolved crossing is capped at its highest usable level and flagged.
- MSL and model-AGL outputs share one column evaluation; model terrain is not a high-resolution terrain correction.

### dry-lenschow-1p2-v2

- Outputs: `usable-lift-msl`, `usable-lift-agl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressureLevelsHpa`, `hgtM`, `tempK`.
- Spatial support: `column`.

Parameters:

- `crossingEpsilonMultiplier`: `8`.
- `crossingFloat32UnitRoundoff`: `5.960464477539063e-8`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `gribQuantizationRelativeHumidityLimit`: `1.05`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumBisectionIterations`: `60`.
- `maximumProfileGapM`: `1000`.
- `maximumProfileTemperatureC`: `60`.
- `maximumSurfacePressureHpa`: `1100`.
- `maximumSurfaceTemperatureC`: `60`.
- `minimumProfileTemperatureC`: `-120`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumSurfacePressureHpa`: `100`.
- `minimumSurfaceTemperatureC`: `-100`.
- `minimumThermalVelocityMps`: `0`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationRelativeTolerance`: `0.000001`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `sinkRateMps`: `1.2`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- Dry parcel calculation; no moist parcel or cloud treatment.
- Clamps normalized surface humidity up to gribQuantizationRelativeHumidityLimit times saturation vapor pressure to saturation.
- Evaluated only for cells in daylight across the trailing flux interval or valid time (solar elevation above minimumSolarElevationDeg); nighttime cells emit no-lift without column evaluation.
- Interval-mean surface fluxes are paired with the endpoint profile, and usable lift requires Lenschow updraft velocity to exceed sinkRateMps (and w* above minimumThermalVelocityMps).
- A stable first resolved level uses a bounded lapse-rate extrapolation to ground; nonpositive surface excess gives zero depth.
- A profile without a resolved crossing is capped at its highest usable level and flagged.
- MSL and model-AGL outputs share one column evaluation; model terrain is not a high-resolution terrain correction.

### native-cloud-bands-v1

- Outputs: `cloud-cover-mid`, `cloud-cover-high`.
- Required inputs: `cloudMidPct`, `cloudHighPct`.
- Spatial support: `column`.

Parameters:


Caveats:

- The source's own middle and high cloud layer cover at valid time, unchanged; each layer's pressure bounds are in its definition.

### native-cloud-model-levels-v3

- Outputs: `surface-lcl-msl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Surface LCL uses the native surface parcel and Bolton condensation temperature.

### native-cloud-v3

- Outputs: `surface-lcl-msl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Surface LCL uses the native surface parcel and Bolton condensation temperature.

### native-convergence-model-levels-v4

- Outputs: `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `bl-w`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `precipitationMmPerHour`, `pblHeightM`, `hgtM`, `tempK`, `spfhKgKg`, `omegaPaS`, `u10mMps`, `v10mMps`, `uWindMps`, `vWindMps`, `pressurePa`.
- Spatial support: `gaussian-neighborhood`.

Parameters:

- `aloftBaseAboveLayerM`: `1000`.
- `aloftCalmWindMps`: `5`.
- `aloftDepthM`: `1500`.
- `aloftFlatReliefM`: `200`.
- `aloftReachCells`: `1`.
- `aloftReliefBlockM`: `20000`.
- `aloftWaveReliefM`: `500`.
- `aloftWaveWindMps`: `10`.
- `filterTruncationSigmas`: `3`.
- `filterWidthCells`: `1`.
- `lowerDepthFraction`: `0.25`.
- `maximumAloftRemovalSpacingM`: `4500`.
- `minimumAloftSpanM`: `1000`.
- `minimumDepthM`: `300`.
- `minimumFilterSigmaM`: `1500`.
- `minimumFilterWeight`: `0.5`.
- `minimumLevelAglM`: `20`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumTerrainDecayM`: `1500`.
- `showerRateMmPerHour`: `1`.
- `terrainDecayCells`: `1`.
- `windConvergenceFilterSigmaM`: `6000`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Model vertical motion as omega, converted to hydrostatic w and pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground; h is the 3x3 maximum PBL depth. A shallow, dark-and-stable or showery 3x3 is no-lift. Gaussian over evaluated cells, sigma = max(filterWidthCells cells, minimumFilterSigmaM), or windConvergenceFilterSigmaM for wind convergence, -div of the 10 m wind with map factors; under minimumFilterWeight of the in-domain kernel weight is no-lift.
- Before filtering, each column mean loses the larger of two same-sign parts, never past zero: the layer mean of level wind dot terrain slope times exp(-AGL / max(terrainDecayCells rows, minimumTerrainDecayM)), and, where rows are up to maximumAloftRemovalSpacingM apart, the strongest mean w within aloftReachCells over aloftDepthM above h + aloftBaseAboveLayerM (wave), weighted by wind speed there and by terrain relief around. bl-convergence is the filtered rest, bounded by the filtered mean.

### native-convergence-v4

- Outputs: `bl-convergence`, `bl-terrain-w`, `bl-wind-convergence`, `bl-w`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `precipitationMmPerHour`, `pblHeightM`, `hgtM`, `tempK`, `spfhKgKg`, `omegaPaS`, `u10mMps`, `v10mMps`, `uWindMps`, `vWindMps`, `pressureLevelsHpa`.
- Spatial support: `gaussian-neighborhood`.

Parameters:

- `aloftBaseAboveLayerM`: `1000`.
- `aloftCalmWindMps`: `5`.
- `aloftDepthM`: `1500`.
- `aloftFlatReliefM`: `200`.
- `aloftReachCells`: `1`.
- `aloftReliefBlockM`: `20000`.
- `aloftWaveReliefM`: `500`.
- `aloftWaveWindMps`: `10`.
- `filterTruncationSigmas`: `3`.
- `filterWidthCells`: `1`.
- `lowerDepthFraction`: `0.25`.
- `maximumAloftRemovalSpacingM`: `4500`.
- `minimumAloftSpanM`: `1000`.
- `minimumDepthM`: `300`.
- `minimumFilterSigmaM`: `1500`.
- `minimumFilterWeight`: `0.5`.
- `minimumLevelAglM`: `20`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumTerrainDecayM`: `1500`.
- `showerRateMmPerHour`: `1`.
- `terrainDecayCells`: `1`.
- `windConvergenceFilterSigmaM`: `6000`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Model vertical motion as omega, converted to hydrostatic w and pressure-weighted over [lowerDepthFraction h, h] above ground with the 10 m terrain-following w at ground; h is the 3x3 maximum PBL depth. A shallow, dark-and-stable or showery 3x3 is no-lift. Gaussian over evaluated cells, sigma = max(filterWidthCells cells, minimumFilterSigmaM), or windConvergenceFilterSigmaM for wind convergence, -div of the 10 m wind with map factors; under minimumFilterWeight of the in-domain kernel weight is no-lift.
- Before filtering, each column mean loses the larger of two same-sign parts, never past zero: the layer mean of level wind dot terrain slope times exp(-AGL / max(terrainDecayCells rows, minimumTerrainDecayM)), and, where rows are up to maximumAloftRemovalSpacingM apart, the strongest mean w within aloftReachCells over aloftDepthM above h + aloftBaseAboveLayerM (wave), weighted by wind speed there and by terrain relief around. bl-convergence is the filtered rest, bounded by the filtered mean.

### native-lift-terrain-clearance-v3

- Outputs: `usable-lift-msl`, `usable-lift-agl`.
- Required inputs: `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `crossingEpsilonMultiplier`: `8`.
- `crossingFloat32UnitRoundoff`: `5.960464477539063e-8`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumBisectionIterations`: `60`.
- `maximumProfileGapM`: `1000`.
- `maximumProfileTemperatureC`: `60`.
- `maximumSurfacePressureHpa`: `1100`.
- `maximumSurfaceTemperatureC`: `60`.
- `minimumProfileTemperatureC`: `-120`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumSurfacePressureHpa`: `100`.
- `minimumSurfaceTemperatureC`: `-100`.
- `minimumThermalVelocityMps`: `0`.
- `saturationRelativeTolerance`: `0.000001`.
- `sinkRateMps`: `1.2`.

Caveats:

- Interpolates native convective-depth top and buoyancy, then solves usable lift depth over the DEM for both MSL and AGL outputs.
- All positive-weight contributors must be convective with usable lift to interpolate; all no-lift contributors (non-convective, surface-stable, or sub-threshold) yield no lift, and mixed statuses are unavailable. Non-cloud support flags combine across donors.
- Cloud support flags come from the native donor with the greatest weight, breaking ties by the lowest row-major index.
- Uses the parent frame daylight interval. Nighttime with valid terrain and native geometric support emits no lift; missing terrain remains unavailable.
- Valley extrapolation is assumed for usable-lift donors and is not empirically validated.
- DEM vertical datum and surface type are recorded in each patch. No vertical-datum conversion is applied.

### native-soaring-model-levels-v3

- Outputs: `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `hgtM`, `tempK`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `pressurePa`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Native shallow-column model-PBL and heat-flux closures retain positive convection below the map sink threshold. Nighttime convection is zero.

### native-soaring-v3

- Outputs: `thermal-velocity`, `thermal-top-msl`, `pbl-height-agl`, `sensible-heat-flux`, `latent-heat-flux`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `hgtM`, `tempK`, `pblHeightM`, `spfhKgKg`, `rhPercent`, `pressureLevelsHpa`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Native shallow-column model-PBL and heat-flux closures retain positive convection below the map sink threshold. Nighttime convection is zero.

### native-star-rating-model-levels-v19

- Outputs: `star-rating`, `star-rating-reason`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `precipitationMmPerHour`, `pblHeightM`, `hgtM`, `tempK`, `spfhKgKg`, `rhPercent`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `capeJkg`, `cloudLowPct`, `cloudTotalPct`, `pressurePa`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `blueCuRampM`: `200`.
- `clearGaleKmh`: `45`.
- `climb0Score`: `0`.
- `climb0X`: `0.8`.
- `climb1Score`: `1`.
- `climb1X`: `1.2`.
- `climb2Score`: `2`.
- `climb2X`: `1.6`.
- `climb3Score`: `3`.
- `climb3X`: `2`.
- `climb4Score`: `4`.
- `climb4X`: `2.6`.
- `climb5Score`: `5`.
- `climb5X`: `3.4`.
- `climbWindLenient0Score`: `5`.
- `climbWindLenient0X`: `22`.
- `climbWindLenient1Score`: `4`.
- `climbWindLenient1X`: `30`.
- `climbWindLenient2Score`: `2.5`.
- `climbWindLenient2X`: `36`.
- `climbWindLenient3Score`: `1`.
- `climbWindLenient3X`: `42`.
- `cloudBonusFullHeightM`: `1000`.
- `cloudBonusRampM`: `400`.
- `cloudBonusStars`: `0.25`.
- `cloudCapSinkRateMps`: `1`.
- `cloudScaleM`: `300`.
- `columnGaleKmh`: `38`.
- `convectiveGustKmhPerMps`: `4.3`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `extremeAloftKmh`: `60`.
- `galeKmh`: `45`.
- `gravityMps2`: `9.80665`.
- `gust0Score`: `5`.
- `gust0X`: `24`.
- `gust1Score`: `3`.
- `gust1X`: `30`.
- `gust2Score`: `1`.
- `gust2X`: `36`.
- `gust3Score`: `0.5`.
- `gust3X`: `40`.
- `gustHazardKmh`: `50`.
- `gustSupport0Score`: `0`.
- `gustSupport0X`: `0`.
- `gustSupport1Score`: `3`.
- `gustSupport1X`: `1`.
- `gustSupport2Score`: `6`.
- `gustSupport2X`: `3`.
- `height0Score`: `0`.
- `height0X`: `200`.
- `height1Score`: `1`.
- `height1X`: `500`.
- `height2Score`: `2`.
- `height2X`: `800`.
- `height3Score`: `3`.
- `height3X`: `1200`.
- `height4Score`: `4`.
- `height4X`: `1700`.
- `height5Score`: `5`.
- `height5X`: `2400`.
- `heightReferenceRidgeShare`: `0.5`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `lowCloud0Score`: `5`.
- `lowCloud0X`: `60`.
- `lowCloud1Score`: `2`.
- `lowCloud1X`: `80`.
- `lowCloud2Score`: `1`.
- `lowCloud2X`: `95`.
- `lowCloudPressureRampHpa`: `50`.
- `lowWindHazardKmh`: `50`.
- `lowWindLenient0Score`: `5`.
- `lowWindLenient0X`: `18`.
- `lowWindLenient1Score`: `3.5`.
- `lowWindLenient1X`: `25`.
- `lowWindLenient2Score`: `2.5`.
- `lowWindLenient2X`: `32`.
- `lowWindLenient3Score`: `1`.
- `lowWindLenient3X`: `38`.
- `maximumConvectiveGustKmh`: `8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumStars`: `0.5`.
- `minimumThermalLevels`: `3`.
- `missingHazardDataStars`: `3`.
- `mixedLayerCapeFactor`: `1.5`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `mountainClearGaleReductionKmh`: `5`.
- `mountainGaleReductionKmh`: `9`.
- `mountainReliefRampM`: `200`.
- `mountainReliefStartM`: `200`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `rainHazardMmPerHour`: `1`.
- `rainParameterised0Score`: `5`.
- `rainParameterised0X`: `0.2`.
- `rainParameterised1Score`: `2`.
- `rainParameterised1X`: `0.5`.
- `rainParameterised2Score`: `1`.
- `rainParameterised2X`: `1`.
- `rainRadiusM`: `5000`.
- `rainResolving0Score`: `5`.
- `rainResolving0X`: `0.1`.
- `rainResolving1Score`: `2`.
- `rainResolving1X`: `0.3`.
- `rainResolving2Score`: `1`.
- `rainResolving2X`: `0.6`.
- `ridgeClearFullM`: `1500`.
- `ridgeClearanceM`: `500`.
- `saturatedLayer0Score`: `1`.
- `saturatedLayer0X`: `300`.
- `saturatedLayer1Score`: `5`.
- `saturatedLayer1X`: `1000`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `showersCapeJkg`: `400`.
- `showersRainMmPerHour`: `0.5`.
- `sinkRateMps`: `1.2`.
- `spreadingHumidity0Score`: `5`.
- `spreadingHumidity0X`: `80`.
- `spreadingHumidity1Score`: `2`.
- `spreadingHumidity1X`: `90`.
- `spreadingOffsetM`: `200`.
- `spreadingRampM`: `400`.
- `stormCape0Score`: `5`.
- `stormCape0X`: `200`.
- `stormCape1Score`: `3`.
- `stormCape1X`: `400`.
- `stormCape2Score`: `1.5`.
- `stormCape2X`: `800`.
- `stormCape3Score`: `1`.
- `stormCape3X`: `1200`.
- `stormCapeJkg`: `1200`.
- `stormCapeWeight0Score`: `0`.
- `stormCapeWeight0X`: `600`.
- `stormCapeWeight1Score`: `0.4`.
- `stormCapeWeight1X`: `1200`.
- `stormCuOffsetM`: `500`.
- `stormCuRampM`: `800`.
- `stormDilationRadiusM`: `15000`.
- `stormGrowthMinimum`: `0.6`.
- `stormMoistRainMmPerHour`: `0.1`.
- `stormRainMmPerHour`: `0.3`.
- `stormRingRadiusM`: `30000`.
- `stormRingStars`: `1`.
- `stormTopHumidityPercent`: `85`.
- `strongThermal0Score`: `5`.
- `strongThermal0X`: `3.6`.
- `strongThermal1Score`: `4`.
- `strongThermal1X`: `4.2`.
- `strongThermal2Score`: `3`.
- `strongThermal2X`: `5`.
- `strongThermalFlat0Score`: `5`.
- `strongThermalFlat0X`: `4.2`.
- `strongThermalFlat1Score`: `4`.
- `strongThermalFlat1X`: `5`.
- `strongThermalFlat2Score`: `3`.
- `strongThermalFlat2X`: `6`.
- `terrainReferenceHighPercentile`: `0.9`.
- `terrainReferenceLowPercentile`: `0.1`.
- `terrainReferenceMinimumShare`: `0.25`.
- `terrainReferenceRadiusM`: `10000`.
- `terrainReferenceSpacings`: `0.75`.
- `unstableStars`: `1.5`.
- `waterDryAirMolarMassRatio`: `0.622`.
- `weakThermalMps`: `1.4`.
- `weakThermalRampMps`: `0.4`.
- `wetStars`: `1`.
- `wind0Score`: `5`.
- `wind0X`: `15`.
- `wind1Score`: `4`.
- `wind1X`: `20`.
- `wind2Score`: `2.5`.
- `wind2X`: `25`.
- `wind3Score`: `1`.
- `wind3X`: `30`.
- `wind4Score`: `0.5`.
- `wind4X`: `36`.
- `windLeniencyRampMps`: `1.5`.
- `windLeniencyStartMps`: `1.5`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Paraglider thermal stars from w* (climb) and usable height above model terrain raised, with relief, heightReferenceRidgeShare of the way to the terrain reference ridge, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated at every valid hour. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.
- Ridge and relief are the terrainReferenceHighPercentile and terrainReferenceLowPercentile of prepared terrain within max(terrainReferenceRadiusM, terrainReferenceSpacings grid spacings), the ridge never below model terrain; under terrainReferenceMinimumShare of that disc with terrain, the 3x3 model terrain stands in.
- Rain on grids up to 4.5 km is the max within rainRadiusM. Storm or showers dilate to stormDilationRadiusM and ring to stormRingRadiusM (capped at stormRingStars). A storm bolt (wet or dry lightning) is itself a storm. Launch-gust excess and convective allowance taper linearly from gust0X to gust2X on raw gust. Missing donors within stormDilationRadiusM set the boundary-incomplete bit.
- Near wind stops at min(ridge + ridgeClearanceM, max(usableTop, ridge + 300 m)), omitting the 1000 m crest above it; clear wind stops at usableTop. Gales and >= gust3X gusts set valid-hour check bits and cap rated hours at minimumStars; hazard hours keep hard wind bits, firing at columnGaleKmh (10 m), galeKmh (column), lowWindHazardKmh, gustHazardKmh, incomplete-profile checks, or extremeAloftKmh above a >= 1 C, Ri_b >= 0.25 lid (>= 200 m AGL, >= ridge, >= usableTop) or >= 1000 m above terrain/ridge.
- Thermal stars require daylight across the flux interval and the sun above minimumSolarElevationDeg at valid time; dark hours keep wind, rain and storm hazards, checks and weather flags and are otherwise night.
- An incomplete wind band keeps observed wind maxima with the wind-profile-missing check and cap; missing CAPE, gust or rain sets hazard-input-missing. Fixed-pressure low-cloud bands ramp out over lowCloudPressureRampHpa; corroborated low-cloud decks (or total cover with a multi-level saturated deck when low cover is unconfirmed) set the low-cloud check bit, excluding cumulus bases within 150 m of surfaceLclM on soarable cumulus days (LCL >= the height reference + 500 m and >= ridge + 150 m).
- Bolt-only cells are excluded from [storm propagation](science.md#hazards-cautions-night-and-bit-encoding).

### native-star-rating-v19

- Outputs: `star-rating`, `star-rating-reason`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `precipitationMmPerHour`, `pblHeightM`, `hgtM`, `tempK`, `spfhKgKg`, `rhPercent`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `capeJkg`, `cloudLowPct`, `cloudTotalPct`, `pressureLevelsHpa`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `blueCuRampM`: `200`.
- `clearGaleKmh`: `45`.
- `climb0Score`: `0`.
- `climb0X`: `0.8`.
- `climb1Score`: `1`.
- `climb1X`: `1.2`.
- `climb2Score`: `2`.
- `climb2X`: `1.6`.
- `climb3Score`: `3`.
- `climb3X`: `2`.
- `climb4Score`: `4`.
- `climb4X`: `2.6`.
- `climb5Score`: `5`.
- `climb5X`: `3.4`.
- `climbWindLenient0Score`: `5`.
- `climbWindLenient0X`: `22`.
- `climbWindLenient1Score`: `4`.
- `climbWindLenient1X`: `30`.
- `climbWindLenient2Score`: `2.5`.
- `climbWindLenient2X`: `36`.
- `climbWindLenient3Score`: `1`.
- `climbWindLenient3X`: `42`.
- `cloudBonusFullHeightM`: `1000`.
- `cloudBonusRampM`: `400`.
- `cloudBonusStars`: `0.25`.
- `cloudCapSinkRateMps`: `1`.
- `cloudScaleM`: `300`.
- `columnGaleKmh`: `38`.
- `convectiveGustKmhPerMps`: `4.3`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `extremeAloftKmh`: `60`.
- `galeKmh`: `45`.
- `gravityMps2`: `9.80665`.
- `gust0Score`: `5`.
- `gust0X`: `24`.
- `gust1Score`: `3`.
- `gust1X`: `30`.
- `gust2Score`: `1`.
- `gust2X`: `36`.
- `gust3Score`: `0.5`.
- `gust3X`: `40`.
- `gustHazardKmh`: `50`.
- `gustSupport0Score`: `0`.
- `gustSupport0X`: `0`.
- `gustSupport1Score`: `3`.
- `gustSupport1X`: `1`.
- `gustSupport2Score`: `6`.
- `gustSupport2X`: `3`.
- `height0Score`: `0`.
- `height0X`: `200`.
- `height1Score`: `1`.
- `height1X`: `500`.
- `height2Score`: `2`.
- `height2X`: `800`.
- `height3Score`: `3`.
- `height3X`: `1200`.
- `height4Score`: `4`.
- `height4X`: `1700`.
- `height5Score`: `5`.
- `height5X`: `2400`.
- `heightReferenceRidgeShare`: `0.5`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `lowCloud0Score`: `5`.
- `lowCloud0X`: `60`.
- `lowCloud1Score`: `2`.
- `lowCloud1X`: `80`.
- `lowCloud2Score`: `1`.
- `lowCloud2X`: `95`.
- `lowCloudPressureRampHpa`: `50`.
- `lowWindHazardKmh`: `50`.
- `lowWindLenient0Score`: `5`.
- `lowWindLenient0X`: `18`.
- `lowWindLenient1Score`: `3.5`.
- `lowWindLenient1X`: `25`.
- `lowWindLenient2Score`: `2.5`.
- `lowWindLenient2X`: `32`.
- `lowWindLenient3Score`: `1`.
- `lowWindLenient3X`: `38`.
- `maximumConvectiveGustKmh`: `8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumStars`: `0.5`.
- `minimumThermalLevels`: `3`.
- `missingHazardDataStars`: `3`.
- `mixedLayerCapeFactor`: `1.5`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `mountainClearGaleReductionKmh`: `5`.
- `mountainGaleReductionKmh`: `9`.
- `mountainReliefRampM`: `200`.
- `mountainReliefStartM`: `200`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `rainHazardMmPerHour`: `1`.
- `rainParameterised0Score`: `5`.
- `rainParameterised0X`: `0.2`.
- `rainParameterised1Score`: `2`.
- `rainParameterised1X`: `0.5`.
- `rainParameterised2Score`: `1`.
- `rainParameterised2X`: `1`.
- `rainRadiusM`: `5000`.
- `rainResolving0Score`: `5`.
- `rainResolving0X`: `0.1`.
- `rainResolving1Score`: `2`.
- `rainResolving1X`: `0.3`.
- `rainResolving2Score`: `1`.
- `rainResolving2X`: `0.6`.
- `ridgeClearFullM`: `1500`.
- `ridgeClearanceM`: `500`.
- `saturatedLayer0Score`: `1`.
- `saturatedLayer0X`: `300`.
- `saturatedLayer1Score`: `5`.
- `saturatedLayer1X`: `1000`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `showersCapeJkg`: `400`.
- `showersRainMmPerHour`: `0.5`.
- `sinkRateMps`: `1.2`.
- `spreadingHumidity0Score`: `5`.
- `spreadingHumidity0X`: `80`.
- `spreadingHumidity1Score`: `2`.
- `spreadingHumidity1X`: `90`.
- `spreadingOffsetM`: `200`.
- `spreadingRampM`: `400`.
- `stormCape0Score`: `5`.
- `stormCape0X`: `200`.
- `stormCape1Score`: `3`.
- `stormCape1X`: `400`.
- `stormCape2Score`: `1.5`.
- `stormCape2X`: `800`.
- `stormCape3Score`: `1`.
- `stormCape3X`: `1200`.
- `stormCapeJkg`: `1200`.
- `stormCapeWeight0Score`: `0`.
- `stormCapeWeight0X`: `600`.
- `stormCapeWeight1Score`: `0.4`.
- `stormCapeWeight1X`: `1200`.
- `stormCuOffsetM`: `500`.
- `stormCuRampM`: `800`.
- `stormDilationRadiusM`: `15000`.
- `stormGrowthMinimum`: `0.6`.
- `stormMoistRainMmPerHour`: `0.1`.
- `stormRainMmPerHour`: `0.3`.
- `stormRingRadiusM`: `30000`.
- `stormRingStars`: `1`.
- `stormTopHumidityPercent`: `85`.
- `strongThermal0Score`: `5`.
- `strongThermal0X`: `3.6`.
- `strongThermal1Score`: `4`.
- `strongThermal1X`: `4.2`.
- `strongThermal2Score`: `3`.
- `strongThermal2X`: `5`.
- `strongThermalFlat0Score`: `5`.
- `strongThermalFlat0X`: `4.2`.
- `strongThermalFlat1Score`: `4`.
- `strongThermalFlat1X`: `5`.
- `strongThermalFlat2Score`: `3`.
- `strongThermalFlat2X`: `6`.
- `terrainReferenceHighPercentile`: `0.9`.
- `terrainReferenceLowPercentile`: `0.1`.
- `terrainReferenceMinimumShare`: `0.25`.
- `terrainReferenceRadiusM`: `10000`.
- `terrainReferenceSpacings`: `0.75`.
- `unstableStars`: `1.5`.
- `waterDryAirMolarMassRatio`: `0.622`.
- `weakThermalMps`: `1.4`.
- `weakThermalRampMps`: `0.4`.
- `wetStars`: `1`.
- `wind0Score`: `5`.
- `wind0X`: `15`.
- `wind1Score`: `4`.
- `wind1X`: `20`.
- `wind2Score`: `2.5`.
- `wind2X`: `25`.
- `wind3Score`: `1`.
- `wind3X`: `30`.
- `wind4Score`: `0.5`.
- `wind4X`: `36`.
- `windLeniencyRampMps`: `1.5`.
- `windLeniencyStartMps`: `1.5`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Paraglider thermal stars from w* (climb) and usable height above model terrain raised, with relief, heightReferenceRidgeShare of the way to the terrain reference ridge, then the minimum of continuous caps for wind in three bands (low, near the terrain, clear of it to the usable top), launch gust, storms, spreading cloud, rain and low cloud. Storms, showers, steady rain and gales are a hazard (no-lift), evaluated at every valid hour. Mixed-layer CAPE is scaled by mixedLayerCapeFactor.
- Ridge and relief are the terrainReferenceHighPercentile and terrainReferenceLowPercentile of prepared terrain within max(terrainReferenceRadiusM, terrainReferenceSpacings grid spacings), the ridge never below model terrain; under terrainReferenceMinimumShare of that disc with terrain, the 3x3 model terrain stands in.
- Rain on grids up to 4.5 km is the max within rainRadiusM. Storm or showers dilate to stormDilationRadiusM and ring to stormRingRadiusM (capped at stormRingStars). A storm bolt (wet or dry lightning) is itself a storm. Launch-gust excess and convective allowance taper linearly from gust0X to gust2X on raw gust. Missing donors within stormDilationRadiusM set the boundary-incomplete bit.
- Near wind stops at min(ridge + ridgeClearanceM, max(usableTop, ridge + 300 m)), omitting the 1000 m crest above it; clear wind stops at usableTop. Gales and >= gust3X gusts set valid-hour check bits and cap rated hours at minimumStars; hazard hours keep hard wind bits, firing at columnGaleKmh (10 m), galeKmh (column), lowWindHazardKmh, gustHazardKmh, incomplete-profile checks, or extremeAloftKmh above a >= 1 C, Ri_b >= 0.25 lid (>= 200 m AGL, >= ridge, >= usableTop) or >= 1000 m above terrain/ridge.
- Thermal stars require daylight across the flux interval and the sun above minimumSolarElevationDeg at valid time; dark hours keep wind, rain and storm hazards, checks and weather flags and are otherwise night.
- An incomplete wind band keeps observed wind maxima with the wind-profile-missing check and cap; missing CAPE, gust or rain sets hazard-input-missing. Fixed-pressure low-cloud bands ramp out over lowCloudPressureRampHpa; corroborated low-cloud decks (or total cover with a multi-level saturated deck when low cover is unconfirmed) set the low-cloud check bit, excluding cumulus bases within 150 m of surfaceLclM on soarable cumulus days (LCL >= the height reference + 500 m and >= ridge + 150 m).
- Bolt-only cells are excluded from [storm propagation](science.md#hazards-cautions-night-and-bit-encoding).

### native-storm-level-v2

- Outputs: `storm-level`.
- Required inputs: `precipitationMmPerHour`, `capeJkg`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `capeRadiusM`: `15000`.
- `dryCapeJkg`: `400`.
- `dryLtngMinimum`: `0.015`.
- `lightningRadiusM`: `5000`.
- `ltngMinimum`: `0.005`.
- `mixedLayerCapeFactor`: `1.5`.
- `parameterisedCapeJkg`: `400`.
- `rainMmPerHour`: `0.3`.
- `rainRadiusM`: `5000`.
- `resolvingCapeJkg`: `600`.

Caveats:

- Level 1 marks dry lightning: rain below rainMmPerHour with model lightning of at least dryLtngMinimum within lightningRadiusM and CAPE of at least dryCapeJkg within capeRadiusM. Level 2 marks rain of at least rainMmPerHour (the maximum within rainRadiusM on grids spaced up to 4.5 km) with CAPE of at least parameterisedCapeJkg (resolvingCapeJkg on those grids) somewhere within capeRadiusM; level 3 adds model lightning of at least ltngMinimum within lightningRadiusM; otherwise 0. Evaluated at every hour.
- Uses most-unstable CAPE where the product lists it and the cell has it, otherwise the declared CAPE (mixed-layer CAPE times mixedLayerCapeFactor). Levels 1 and 3 are written only where the product lists a lightning input; without one the level is 0 or 2. Missing rain is unavailable, and so is rain of at least rainMmPerHour or dry lightning of at least dryLtngMinimum with no CAPE within capeRadiusM; a cell missing CAPE or lightning drops out of its neighbours' search.

### native-surface-model-levels-v1

- Outputs: `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`.
- Required inputs: `temp2mK`, `specificHumidity2mKgKg`, `surfacePressurePa`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Source CAPE parcel and cloud-layer definitions are recorded in provenance. Instantaneous gust inputs retain their source diagnostic meaning.

### native-surface-v1

- Outputs: `cape-jkg`, `cloud-cover-total`, `cloud-cover-low`, `sfc-temp-c`, `sfc-dewpoint-c`, `mslp-hpa`.
- Required inputs: `temp2mK`, `specificHumidity2mKgKg`, `surfacePressurePa`, `mslpPa`, `capeJkg`, `cloudTotalPct`, `cloudLowPct`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Source CAPE parcel and cloud-layer definitions are recorded in provenance. Instantaneous gust inputs retain their source diagnostic meaning.

### native-visibility-v1

- Outputs: `visibility`.
- Required inputs: `visibilityM`.
- Spatial support: `column`.

Parameters:


Caveats:

- Surface horizontal visibility at valid time, clamped to 0–60,000 m; source diagnostic definitions are in the layer definition.

### native-wind-model-levels-v3

- Outputs: `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pblHeightM`, `hgtM`, `tempK`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `pressurePa`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Earth-relative vectors integrate from model ground to resolved thermal top or model PBL top, with the 10 m vector anchored at ground; missing segments remain unavailable.

### native-wind-v3

- Outputs: `wind-10m-u`, `wind-10m-v`, `wind-gust-10m`, `bl-mean-wind-u`, `bl-mean-wind-v`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pblHeightM`, `hgtM`, `tempK`, `uWindMps`, `vWindMps`, `u10mMps`, `v10mMps`, `gust10mMps`, `pressureLevelsHpa`.
- Spatial support: `column`.

Parameters:

- `cloudCapSinkRateMps`: `1`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumShallowTemperatureC`: `1.5`.
- `minimumLevelAglM`: `20`.
- `minimumShearMps`: `0.2`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumThermalLevels`: `3`.
- `mixedLayerPoissonExponent`: `0.2854`.
- `nearSaturationSpreadC`: `0.5`.
- `overdevelopmentRelativeHumidityPercent`: `85`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `shallowLatentHeatCoefficient`: `0.000245268`.
- `shallowTemperaturePerFlux`: `0.012`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- All inputs belong to one normalized frame; fluxes retain their declared trailing window and profiles use its endpoint.
- Input dependencies describe the output group. Missing optional source fields leave only their dependent outputs unavailable.
- Earth-relative vectors integrate from model ground to resolved thermal top or model PBL top, with the 10 m vector anchored at ground; missing segments remain unavailable.

### supported-terrain-column-1p2-model-levels-v4

- Outputs: `usable-lift-msl`, `usable-lift-agl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressurePa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `crossingEpsilonMultiplier`: `8`.
- `crossingFloat32UnitRoundoff`: `5.960464477539063e-8`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `gribQuantizationRelativeHumidityLimit`: `1.05`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumBelowGroundExtrapolationM`: `1000`.
- `maximumBisectionIterations`: `60`.
- `maximumProfileGapM`: `1000`.
- `maximumProfileTemperatureC`: `60`.
- `maximumSurfacePressureHpa`: `1100`.
- `maximumSurfaceTemperatureC`: `60`.
- `minimumProfileTemperatureC`: `-120`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumSurfacePressureHpa`: `100`.
- `minimumSurfaceTemperatureC`: `-100`.
- `minimumThermalVelocityMps`: `0`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationRelativeTolerance`: `0.000001`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `sinkRateMps`: `1.2`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- Reconstructs environmental temperature profiles at each DEM cell over height-supported bilinear donor columns (up to maximumBelowGroundExtrapolationM below native ground) and transfers horizontal donor-ground surface anomalies.
- Interpolates donor relative humidity and surface heat fluxes over height-supported weights, then reconstructs specific humidity at the fine temperature and hypsometric pressure. Clamps native supersaturation up to gribQuantizationRelativeHumidityLimit to saturation.
- Applies harmonic below-ground depth damping to the surface-environment ground diagnostic while lifting the dry parcel through the reconstructed profile.
- When fine terrain lies below every donor support bound (beyond maximumBelowGroundExtrapolationM), falls back to valid same-frame native-lift-terrain-clearance-v3 fields without inventing a local surface state.
- Uses the parent frame daylight interval; DEM vertical datum and surface type are recorded in each patch with no vertical-datum conversion.
- Cloud support flags come from the native donor with the greatest weight, breaking ties by the lowest row-major index.

### supported-terrain-column-1p2-v4

- Outputs: `usable-lift-msl`, `usable-lift-agl`.
- Required inputs: `terrainM`, `surfacePressurePa`, `temp2mK`, `specificHumidity2mKgKg`, `sensibleHeatFluxWm2`, `latentHeatFluxWm2`, `pressureLevelsHpa`, `hgtM`, `tempK`, `convectiveDepthTopMslM`, `buoyancyM2S3`, `branch`, `terrainElevationM`, `nativeCloudSupport`.
- Spatial support: `bilinear-neighborhood`.

Parameters:

- `crossingEpsilonMultiplier`: `8`.
- `crossingFloat32UnitRoundoff`: `5.960464477539063e-8`.
- `dryAirGasConstantJkgK`: `287.05`.
- `dryAirHeatCapacityJkgK`: `1004`.
- `dryLapseRateKperM`: `0.0098`.
- `gravityMps2`: `9.80665`.
- `gribQuantizationRelativeHumidityLimit`: `1.05`.
- `kelvinOffset`: `273.15`.
- `latentHeatVaporizationJkg`: `2501000`.
- `lenschowPeakZeta`: `0.3125`.
- `lenschowScale`: `4`.
- `lenschowShape`: `0.8`.
- `maximumBelowGroundExtrapolationM`: `1000`.
- `maximumBisectionIterations`: `60`.
- `maximumProfileGapM`: `1000`.
- `maximumProfileTemperatureC`: `60`.
- `maximumSurfacePressureHpa`: `1100`.
- `maximumSurfaceTemperatureC`: `60`.
- `minimumProfileTemperatureC`: `-120`.
- `minimumSolarElevationDeg`: `-0.833`.
- `minimumSurfacePressureHpa`: `100`.
- `minimumSurfaceTemperatureC`: `-100`.
- `minimumThermalVelocityMps`: `0`.
- `pascalsPerHectopascal`: `100`.
- `saturationExponent`: `17.67`.
- `saturationRelativeTolerance`: `0.000001`.
- `saturationTemperatureOffsetC`: `243.5`.
- `saturationVaporPressureScaleHpa`: `6.112`.
- `sinkRateMps`: `1.2`.
- `waterDryAirMolarMassRatio`: `0.622`.

Caveats:

- Reconstructs environmental temperature profiles at each DEM cell over height-supported bilinear donor columns (up to maximumBelowGroundExtrapolationM below native ground) and transfers horizontal donor-ground surface anomalies.
- Interpolates donor relative humidity and surface heat fluxes over height-supported weights, then reconstructs specific humidity at the fine temperature and hypsometric pressure. Clamps native supersaturation up to gribQuantizationRelativeHumidityLimit to saturation.
- Applies harmonic below-ground depth damping to the surface-environment ground diagnostic while lifting the dry parcel through the reconstructed profile.
- When fine terrain lies below every donor support bound (beyond maximumBelowGroundExtrapolationM), falls back to valid same-frame native-lift-terrain-clearance-v3 fields without inventing a local surface state.
- Uses the parent frame daylight interval; DEM vertical datum and surface type are recorded in each patch with no vertical-datum conversion.
- Cloud support flags come from the native donor with the greatest weight, breaking ties by the lowest row-major index.

### trailing-precipitation-rate-v2

- Outputs: `precip-rate`.
- Required inputs: `precipitationMmPerHour`.
- Spatial support: `column`.

Parameters:

- `minimumRateMmPerHour`: `0`.

Caveats:

- The adapter supplies liquid-water-equivalent rate for the declared trailing interval, including accumulation differencing.
- Evaluated at every retained forecast time. Negative, non-finite or explicitly missing rates are unavailable.

### Normalized input vocabulary

- `capeJkg`: `convective-available-potential-energy`; units `J/kg`; dimensions `cell`; vertical reference `source parcel declared in provenance`; time support `valid-time`; missingness `explicit-cell-mask`.
- `capeMostUnstableJkg`: `convective-available-potential-energy`; units `J/kg`; dimensions `cell`; vertical reference `most-unstable parcel (GRIB 255-0 mb above ground)`; time support `valid-time`; missingness `explicit-cell-mask`.
- `cloudHighPct`: `cloud-cover-high`; units `%`; dimensions `cell`; vertical reference `source high-cloud layer`; time support `valid-time`; missingness `explicit-cell-mask`.
- `cloudLowPct`: `cloud-cover-low`; units `%`; dimensions `cell`; vertical reference `source low-cloud layer`; time support `valid-time`; missingness `explicit-cell-mask`.
- `cloudMidPct`: `cloud-cover-mid`; units `%`; dimensions `cell`; vertical reference `source middle-cloud layer`; time support `valid-time`; missingness `explicit-cell-mask`.
- `cloudTotalPct`: `cloud-cover-total`; units `%`; dimensions `cell`; vertical reference `atmospheric column`; time support `valid-time`; missingness `explicit-cell-mask`.
- `gust10mMps`: `wind-gust`; units `m/s`; dimensions `cell`; vertical reference `10 m model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `hgtM`: `geopotential-height`; units `m`; dimensions `level-cell`; vertical reference `MSL at profile levels (isobaric or model levels)`; time support `valid-time`; missingness `explicit-cell-mask`.
- `latentHeatFluxWm2`: `upward-latent-heat-flux`; units `W/m2`; dimensions `cell`; vertical reference `surface`; time support `interval-mean`; missingness `explicit-cell-mask`.
- `lightningThreat`: `lightning-threat`; units `1`; dimensions `cell`; vertical reference `atmospheric column`; time support `interval-maximum`; missingness `explicit-cell-mask`.
- `mslpPa`: `mean-sea-level-pressure`; units `Pa`; dimensions `cell`; vertical reference `MSL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `omegaPaS`: `pressure-vertical-velocity`; units `Pa/s`; dimensions `level-cell`; vertical reference `native model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `pblHeightM`: `boundary-layer-height`; units `m`; dimensions `cell`; vertical reference `model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `precipitationMmPerHour`: `liquid-water-equivalent-precipitation-rate`; units `mm/h`; dimensions `cell`; vertical reference `surface`; time support `interval-mean`; missingness `explicit-cell-mask`.
- `pressureLevelsHpa`: `air-pressure-coordinate`; units `hPa`; dimensions `level`; vertical reference `strictly decreasing isobaric levels`; time support `static`; missingness `all-levels-required`.
- `pressurePa`: `air-pressure`; units `Pa`; dimensions `level-cell`; vertical reference `terrain-following model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `rhPercent`: `relative-humidity`; units `%`; dimensions `level-cell`; vertical reference `native model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `sensibleHeatFluxWm2`: `upward-sensible-heat-flux`; units `W/m2`; dimensions `cell`; vertical reference `surface`; time support `interval-mean`; missingness `explicit-cell-mask`.
- `specificHumidity2mKgKg`: `specific-humidity`; units `kg/kg`; dimensions `cell`; vertical reference `2 m model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `spfhKgKg`: `specific-humidity`; units `kg/kg`; dimensions `level-cell`; vertical reference `native model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `surfacePressurePa`: `air-pressure`; units `Pa`; dimensions `cell`; vertical reference `surface`; time support `valid-time`; missingness `explicit-cell-mask`.
- `temp2mK`: `air-temperature`; units `K`; dimensions `cell`; vertical reference `2 m model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `tempK`: `air-temperature`; units `K`; dimensions `level-cell`; vertical reference `profile levels (isobaric or model levels)`; time support `valid-time`; missingness `explicit-cell-mask`.
- `terrainM`: `geopotential-height`; units `m`; dimensions `cell`; vertical reference `MSL`; time support `static`; missingness `explicit-cell-mask`.
- `u10mMps`: `eastward-wind`; units `m/s`; dimensions `cell`; vertical reference `10 m model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `uWindMps`: `eastward-wind`; units `m/s`; dimensions `level-cell`; vertical reference `native model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `v10mMps`: `northward-wind`; units `m/s`; dimensions `cell`; vertical reference `10 m model AGL`; time support `valid-time`; missingness `explicit-cell-mask`.
- `vWindMps`: `northward-wind`; units `m/s`; dimensions `level-cell`; vertical reference `native model levels`; time support `valid-time`; missingness `explicit-cell-mask`.
- `visibilityM`: `horizontal-visibility`; units `m`; dimensions `cell`; vertical reference `surface`; time support `valid-time`; missingness `explicit-cell-mask`.

## Resource limits

Configured limits from [capacity.ts](../apps/batch/src/capacity.ts) and [serving budgets](serving-budgets.md).

Complete-build limits:

- `elapsedMs`: `10800000`.
- `gridCells`: `4000000`.
- `numericBytes`: `137438953472`.
- `peakRssBytes`: `8589934592`.
- `samplePackBytes`: `268435456`.
- `tiles`: `5000000`.
- `workingSetBytes`: `4294967296`.

Shared limits and storage constants:

- `CELL_BYTES`: `5`.
- `DEFAULT_PROBE_TIMEOUT_MS`: `30000`.
- `DEFAULT_REQUEST_TIMEOUT_MS`: `15000`.
- `MAX_COVERAGE_BITSET_BYTES`: `524288`.
- `MAX_COVERAGE_DESCRIPTOR_BYTES`: `131072`.
- `MAX_FORECAST_SHARDS`: `256`.
- `MAX_GRID_CELLS`: `4000000`.
- `MAX_GRID_DIMENSION`: `2147483647`.
- `MAX_JSON_CONTAINER_ENTRIES`: `512`.
- `MAX_MANIFEST_BYTES`: `524288`.
- `MAX_MANIFEST_JSON_TOKENS`: `32768`.
- `MAX_METADATA_JSON_TOKENS`: `8192`.
- `MAX_MODEL_WORKERS`: `3`.
- `MAX_NATIVE_ZOOM`: `10`.
- `MAX_PACK_CHANNELS`: `8192`.
- `MAX_POINTER_ACTIVATIONS`: `32`.
- `MAX_POINTER_BYTES`: `131072`.
- `MAX_POINT_RESPONSE_BYTES`: `1048576`.
- `MAX_PROFILE_LEVELS`: `256`.
- `MAX_PROVENANCE_BYTES`: `4194304`.
- `MAX_PROVENANCE_JSON_TOKENS`: `262144`.
- `MAX_RETAINED_BUILDS`: `256`.
- `MAX_SAMPLE_POINTS`: `64`.
- `MAX_SAMPLE_RANGE_BYTES`: `262144`.
- `MAX_SAMPLE_VALUES`: `256`.
- `MAX_SPARSE_COVERAGE_BYTES`: `268435456`.
- `MAX_TILE_BYTES`: `1048576`.
- `RETENTION_DAYS`: `2`.
- `SAMPLE_BLOCK_SIZE`: `16`.

## API reference

The checked-in [OpenAPI document](reference/openapi.json) is generated from the [route table](../apps/api/src/routes.ts); the Worker serves it at `/openapi.json` and interactively at `/docs`.

- `GET /docs`.
- `GET /healthz`.
- `GET /openapi.json`.
- `GET /v1/catalog`.
- `GET /v1/events/lift-fallback`.
- `GET /v1/history/{model}/runs`.
- `GET /v1/history/{model}/runs/{buildId}`.
- `GET /v1/history/{model}/runs/{buildId}/launches/{z}/{x}/{y}`.
- `GET /v1/models/{model}/latest`.
- `GET /v1/models/{model}/runs`.
- `GET /v1/models/{model}/runs/{buildId}`.
- `GET /v1/models/{model}/runs/{buildId}/data-layout`.
- `GET /v1/models/{model}/runs/{buildId}/data/{frame}`.
- `GET /v1/models/{model}/runs/{buildId}/data/{frame}/pack`.
- `GET /v1/models/{model}/runs/{buildId}/data/{frame}/{kind}/{tile}`.
- `GET /v1/models/{model}/runs/{buildId}/launches/{z}/{x}/{y}`.
- `GET /v1/models/{model}/runs/{buildId}/profile`.
- `GET /v1/models/{model}/runs/{buildId}/provenance`.
- `GET /v1/models/{model}/runs/{buildId}/route-estimate`.
- `GET /v1/models/{model}/runs/{buildId}/route-pack`.
- `GET /v1/models/{model}/runs/{buildId}/route-packs`.
- `GET /v1/models/{model}/runs/{buildId}/sample`.
- `GET /v1/models/{model}/runs/{buildId}/samples`.
- `GET /v1/models/{model}/runs/{buildId}/series`.
- `GET /v1/models/{model}/runs/{buildId}/series/pack`.
- `GET /v1/models/{model}/runs/{buildId}/transect`.
- `GET /v1/models/{model}/runs/{buildId}/xc/{z}/{x}/{y}`.
- `GET /v1/palettes/{id}.json`.
- `GET /v1/palettes/{id}.svg`.
- `GET /v1/terrain/ridge/{build}/manifest`.
- `GET /v1/terrain/ridge/{build}/{z}/{x}/{y}`.
