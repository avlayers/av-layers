# AV Layers pilot review

Chromium captures of the real components with controlled forecast and terrain inputs. Each pair compares `9436df22` with the corresponding fix. Dimensions refer to the browser viewport. Component crops show the affected controls.

## Route departure warnings

The ICON-EU fixture combines gusts and low-level wind. A separate departure crosses a missing interval under a headwind. The hour stays unrated and legible in both themes.

| Case | Before | After |
|---|---|---|
| Gusts and wind · phone | ![phone before](route/1209-gusts-phone-before.png) | ![phone after](route/1209-gusts-phone-after.png) |
| Gusts and wind · desktop | ![desktop before](route/1209-gusts-desktop-before.png) | ![desktop after](route/1209-gusts-desktop-after.png) |
| Incomplete check · phone | ![phone before](route/1214-missing-phone-before.png) | ![phone after](route/1214-missing-phone-after.png) |
| Incomplete check · desktop | ![desktop before](route/1214-missing-desktop-before.png) | ![desktop after](route/1214-missing-desktop-after.png) |
| Missing interval with headwind · phone | ![phone before](route/1214-headwind-phone-before.png) | ![phone after](route/1214-headwind-phone-after.png) |
| Missing interval with headwind · desktop | ![desktop before](route/1214-headwind-desktop-before.png) | ![desktop after](route/1214-headwind-desktop-after.png) |

[Review PR #1241](https://github.com/avlayers/av-layers/pull/1241)

## Wave hour switch

The replacement 14:00 request is delayed. All 48 old rotor marks and their scrub values clear during the wait.

| Case | Before | After |
|---|---|---|
| Pending transect · phone | ![phone before](wave/1211-pending-phone-before.png) | ![phone after](wave/1211-pending-phone-after.png) |
| Pending transect · desktop | ![desktop before](wave/1211-pending-desktop-before.png) | ![desktop after](wave/1211-pending-desktop-after.png) |

[Review PR #1242](https://github.com/avlayers/av-layers/pull/1242)

## Airspace rotation

Rotate a clear west–east section to south–north. The new count waits for the matching terrain and zones. Both versions settle on one zone in this fixture.

| Case | Before | After |
|---|---|---|
| Waiting for the new section · phone | ![phone before](airspace/1212-rotation-phone-before.png) | ![phone after](airspace/1212-rotation-phone-after.png) |
| Waiting for the new section · desktop | ![desktop before](airspace/1212-rotation-desktop-before.png) | ![desktop after](airspace/1212-rotation-desktop-after.png) |
| After the response · phone | ![phone before](airspace/1212-settled-phone-before.png) | ![phone after](airspace/1212-settled-phone-after.png) |
| After the response · desktop | ![desktop before](airspace/1212-settled-desktop-before.png) | ![desktop after](airspace/1212-settled-desktop-after.png) |

[Review PR #1243](https://github.com/avlayers/av-layers/pull/1243)

## Glide on a steep ridge

On synthetic terrain, the original alternates between 12 and 24 km. The fix settles after 12 → 24 → 12 km, fits once and shows 442.6 km² of reach. The neutral background isolates the overlay.

| Case | Before | After |
|---|---|---|
| Range and map fit · phone | ![phone before](glide/1215-glide-phone-before.png) | ![phone after](glide/1215-glide-phone-after.png) |
| Range and map fit · desktop | ![desktop before](glide/1215-glide-desktop-before.png) | ![desktop after](glide/1215-glide-desktop-after.png) |

[Review PR #1244](https://github.com/avlayers/av-layers/pull/1244)

## Wave plot bounds and gaps

On the phone the top gridline now reads 6,000 m. On desktop the first tick reads 0 mi, the missing 600 m velocity stays blank and an 8,500 m cloud leaves no stripe at the chart ceiling.

| Case | Before | After |
|---|---|---|
| Top of chart · phone | ![phone before](wave/1216-top-phone-before.png) | ![phone after](wave/1216-top-phone-after.png) |
| Start of transect · desktop | ![desktop before](wave/1216-wide-desktop-before.png) | ![desktop after](wave/1216-wide-desktop-after.png) |
| Missing velocity · desktop | ![desktop before](wave/1217-gap-desktop-before.png) | ![desktop after](wave/1217-gap-desktop-after.png) |
| Cloud above plot · desktop | ![desktop before](wave/1219-clouds-desktop-before.png) | ![desktop after](wave/1219-clouds-desktop-after.png) |

[Review PR #1238](https://github.com/avlayers/av-layers/pull/1238)

## Summit wind and terrain

The corrected 1,150 m terrain is above the 900 m top of lift and the 750 m MSL level. Both are masked. The crest wind reverses and the lee cue appears in all six hours.

| Case | Before | After |
|---|---|---|
| Top of lift · phone | ![phone before](summit/tol-phone-before.png) | ![phone after](summit/tol-phone-after.png) |
| Top of lift · desktop | ![desktop before](summit/tol-desktop-before.png) | ![desktop after](summit/tol-desktop-after.png) |
| 750 m MSL · phone | ![phone before](summit/crest-phone-before.png) | ![phone after](summit/crest-phone-after.png) |
| 750 m MSL · desktop | ![desktop before](summit/crest-desktop-before.png) | ![desktop after](summit/crest-desktop-after.png) |

[Review PR #1252](https://github.com/avlayers/av-layers/pull/1252)
