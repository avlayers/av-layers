# Launch page jobs

A club pilot can change day with one tap. Comparing three launch hours
takes three separate readings. Use these tasks to compare prototypes for
[#1034](https://github.com/avlayers/av-layers/issues/1034).

## First screen

[Annecy – Planfait](../../apps/preview/src/features/launches/launch-page.tsx),
960 m, Monday 21 December 2026 13:00 CET. ICON-EU 00Z
`20261221T034140Z-1da40883-6a0d-48a1-b526-87e62ce8a80d`. Heights and
positions below are CSS pixels from a fresh page, before scrolling.
Count only whole day buttons and simultaneous hours with wind and gust.

| Capture | Days | Hours | Bar / reading area / dock | Windgram visible | Models top |
|---|---:|---:|---:|---:|---:|
| [390 × 844](img/planfait-phone.jpg) | 4 | 1 | 47 / 619 / 170 | 131 | 1,741 |
| [130%](img/planfait-large.jpg) | 3 | 1 | 47 / 424 / 170 | 0 | 1,664 |
| [200%](img/planfait-double.jpg) | 2 | 0 | 47 / 197 / 170 | 0 | 1,579 |
| [1440 × 900](img/planfait-wide.jpg) | 4 | 1 | 51 / 721 / 120 | 395 | 1,953 |

At 200% the dock starts at y=244, above the selected hour at y=255.
At 130% Map and the span controls clip. Check both at large sizes.
The dock repeats time and hazard. The hour strip alone gives no gust.
Large text uses browser zoom equivalents at 300 × 649 and 195 × 422
on the same phone. Also test the largest system font on hardware.

## Repeat on each prototype

- **Day.** Tap Tuesday once. Read the selected day and 13:00 at the hill,
  even with the phone in Denver. Check the partial Thursday count.
- **Window.** Tap 43%, 47% and 51% across the hour strip. Read the summary
  after each tap. Tuesday 12–14 local gave SE 2 G12, W 2 G11 and W 4 G15 km/h
  (hourly maximum gust). Compare directions against the rose and check
  hazards and climb at each hour. Count how many complete hours fit
  together and swipes to the rest of daylight.
- **Models.** At Monday 13:00 scroll past three charts to Models. Read the
  hazard split and two rows at Selected Hour, zero taps. The table reports
  boundary-layer mean wind. For launch wind, read the summary, open the
  model picker and choose GFS, then reread. Expect two taps on immediate-commit menus.
  The replay selected GFS directly through the native control. S 3 G14 km/h (1 h max) became SW 4 G6 km/h (instant).
- **Briefing.** Tap Copy link once at Tuesday 14:00. Open the captured URL
  in a new tab. Name, model, local hour, units and summary matched.
  Try `t=2026-12-01T12:00:00Z`. The missing 13:00 stayed unavailable,
  with a separate action to accept a replacement.
- **Scrolling.** Swipe upward starting on each chart. On the phone the
  page scrolled 354→563 over Windgram, 792→1,128 over Meteogram and
  1,195→1,490 over Sounding. Check both axes and keyboard use.

At `50ad1e5b` serve the production preview build against the public API.
Open this path in Chrome 159 with empty storage and service workers blocked.

```text
/launches/fr-haute-savoie-annecy-planfait?model=icon-eu&t=2026-12-21T12:00:00.000Z&ref=agl&span=3d&units=metric
```

At 390 × 844, 1×, 4× CPU slowdown, 150 ms latency and 1.6 / 0.75 Mbps
down/up, the first animation frame with gust, model and day buttons took
3,030, 3,012 and 2,999 ms from navigation. Median **3.01 s** on an emulated
phone. Recheck under load on device before setting a budget.

## Jobs to preserve

[Roles, gates and seams](../pilots.md) use their numbers below. Role 3 compares
hills, 6 returns to one, 7 teaches, 11 audits the weather and 13 opens a link.

| Job | Role · gate · seam | Current location | Prototype check |
|---|---|---|---|
| Identify the hill and facing | 6,13 · 1 · 1,11 | Title, height, region, site link and rose | Keep attribution, sectors and estimated or unknown states. Revisit launch info behind the name. |
| Choose a day or peak | 6,7 · 0 · 4,11 | Dock days, counts, peak jump and time strip | Keep one tap, local date, strongest hour, unchecked peaks and gaps. |
| Read a launch window | 6,7 · 1 · 1,4 | Selected hour, stars, rose, wind and gust period | Revisit hourly comparison. Show limits, climb and hazards together. Separate gentle air from missing values. |
| Check clearance | 7,11 · 1 · 1,9 | Ceiling, peak net, shear, airspace and terrain detail | Keep base vs top of lift, launch vs ground, AGL/MSL and units. |
| Audit the forecast | 11 · 2 · 2,8 | Model, run age, edge and parent checks, prior values, updates and retry | Keep provenance, previous run, expiry, withdrawal, missing hours and explicit replacement. |
| Follow a day in depth | 6,11 · 2 · 2,4 | Windgram, Meteogram, forecast Sounding, keys and term tips | Keep 1d/3d, common hour, profiles and vertical scrolling. Revisit one chart at a time. |
| Check disagreement | 3,11 · 2 · 3,8 | Models table and header picker | Keep hour vs daily peak, resolution, families and hazard split. Revisit single-tap switching, aligned axes, linked cursor and hourly table. |
| Compare hills and plan | 3 · 2–3 · 2,3,6 | Nearby distance and bearing, directory, Map and coordinate links | Keep the selected instant and settings across places. |
| Hand off a briefing | 3,13 · 4 · 7,11 | Copy link and shared preview | Keep local time, model, run when pinned, units, span, reference and history. |
| Read it on the hill | 6,7 · 1 · 9,10 | Display settings, save, session warning and launch download | Keep mixed units, contrast, independent chart theme, saved places, coverage and honest offline gaps. |

### Jobs requiring additional data

| Earlier capability | Role · gate · seam | Recommendation |
|---|---|---|
| Station compass, gust, verdict and 12 h history | 6,7,11 · 4 · 1,8 | Revisit with station location, age and limits beside the current forecast. |
| NWS and ECMWF hourly series | 3,11 · 2 · 3,8 | Revisit independent sources with surface and aloft wind, launch sectors, mixing height and cloud on one axis. |
| Terrain sunlight | 6,7 · 2 · 4 | Keep sunrise and sunset in the header. Revisit slope illumination with shading data. |
| NWS discussion | 11 · 2 · 8 | Drop from the first screen. Revisit regional links in forecast details. |
| Balloon soundings | 11 · 4 · 8 | Revisit observed profiles with launch distance and observation time beside the forecast sounding. |

Site © [ParaglidingEarth](https://www.paragliding.earth/),
[CC BY-SA 3.0](https://creativecommons.org/licenses/by-sa/3.0/).
