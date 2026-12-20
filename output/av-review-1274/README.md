# Pilot checks · December 20, 2026

The baseline is [baf25c42](https://github.com/avlayers/av-layers/commit/baf25c42746f5acecbaa96a8fb5e45eaf51f4091). Each pair uses the same viewport in Chromium.

## [Place card at phone zoom](https://github.com/avlayers/av-layers/issues/1170)

Coronet Peak at 180 × 280 CSS pixels. Route received 105 of 225 sampled taps and the model received 224 of 480. Both receive every sample after the fix. All four head actions receive 225 of 225 samples across their 44 px targets. The name has 104 px. [Detail](place/detail-280.png), [More](place/menu-280.png), [terrain](place/extra-ceiling-terrain.png) and [Clock](place/clock-280.png) show the open and scrolled states.

| Size | Before | After |
| --- | --- | --- |
| 180 × 280 | ![Before](place/180x280-before.png) | ![After](place/180x280-after.png) |
| 180 × 320 | ![Before](place/180x320-before.png) | ![After](place/180x320-after.png) |
| 206 × 330 | ![Before](place/206x330-before.png) | ![After](place/206x330-after.png) |
| 360 × 640 | ![Before](place/360x640-before.png) | ![After](place/360x640-after.png) |

## [Empty Clock](https://github.com/avlayers/av-layers/issues/1276)

With no saved build, load the shell and block forecast requests at 390 × 844. The disabled slider now clears its busy state when the request fails. Reconnecting starts the next request and clears the old error.

| State | Before | After |
| --- | --- | --- |
| Auto offline | ![Before](clock/auto-offline-before.png) | ![After](clock/auto-offline-after.png) |
| Auto retry | ![Before](clock/auto-retry-before.png) | ![After](clock/auto-retry-after.png) |
| GFS offline | ![Before](clock/gfs-offline-before.png) | ![After](clock/gfs-offline-after.png) |
| GFS retry | ![Before](clock/gfs-retry-before.png) | ![After](clock/gfs-retry-after.png) |

## [Airspace source date](https://github.com/avlayers/av-layers/issues/1279)

Both builds used the December 14 release tag. The launch credit already showed the date. The map credit gains the date and licence, and the launch date stays on one line.

| View | Before | After |
| --- | --- | --- |
| Map · 390 px | ![Before](airspace/about-390-before.png) | ![After](airspace/about-390-after.png) |
| Launches · 390 px | ![Before](airspace/launch-390-before.png) | ![After](airspace/launch-390-after.png) |
| Map · 1280 px | ![Before](airspace/about-1280-before.png) | ![After](airspace/about-1280-after.png) |
| Launches · 1280 px | ![Before](airspace/launch-1280-before.png) | ![After](airspace/launch-1280-after.png) |
