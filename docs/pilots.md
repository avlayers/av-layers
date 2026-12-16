# Pilot workflows

Target roles, decision gates, constraints, and review seams for every user-facing surface in [`apps/preview`](../apps/preview/README.md) and [`packages/windgram`](../packages/windgram/README.md).

## Scope and invariants

- **Craft and terrain.** Foot-launched and winch-towed paragliding and hang gliding across mountain sites, flatland tow strips, hike and fly summits, vol-biv corridors, tandem operations, school hills, and XC tasks. Coastal laminar ridge soaring and sailplane polar workflows stay out of scope.
- **Accountless continuity.** State travels without user accounts through URL parameters, QR codes encoding those URLs, browser bookmarks, device-saved places (`av.places.v1`), and [offline packs](decisions/0006-service-worker.md).
- **Two entry doors, one session.** Pilots enter either through a bookmarked launch page (`/launches/<slug>`) or through the map (`/`). Crossing between `/launches/<slug>`, the map `PointCard`, `Glide`, and `RoutePlanner` preserves the site or coordinates, requested UTC instant, selected model, and units.

## Decision gates

Every flight passes through five progressive gates. Earlier gates answer in a single glance; deeper tools stay out of the way until earlier gates pass.

| Gate | Budget | Pilot question | Required surface behaviour |
|---|---|---|---|
| **0. Outlook** | 10 s | Which day in the next week merits blocking a calendar or booking a slot? | Day star chips, run-to-run shift arrows (`↑`/`↓`), and `Models` direction and hazard spread across saved launches. |
| **1. Viable & safe** | 10 s | Is launch wind in sector, what is wind doing up through `TOL` and above `TOL`, is cloudbase above launch, and what hazards apply? | One-glance readout of `10 m` wind and gust against launch sectors, vertical shear through and above `TOL`, `TOL` and cloudbase height relative to launch, and rain, gust-front, storm, shear, lee, or low-ceiling badges. |
| **2. Character & site** | 1–2 min | Which window works (dawn sledder, midday XC, evening glass-off), and which regional hill fits best? | Full-day daylight strip (`06:00–21:00`), `Windgram` column evolution, and rapid comparison across saved or visible launches at the selected hour. |
| **3. Tactical plan** | 5–15 min | Where do transitions, convergences, airspace steps, glide margins, and landing or camp options line up in time? | Time-coupled map scrubbing (`Dry top`, `Climb`, `Convergence`, clouds, rain, airspace), `Glide` terrain clearance with conservative sink, and `RoutePlanner` arrival hours from the wind triangle across cruise speeds and launch times. |
| **4. Reality, share & fly** | 30 s | Do live stations match the current-hour forecast, and how fast does the plan reach the group chat and flight instrument? | Live station observed-versus-forecast delta on the drive, clean chat link previews, Desktop-to-Phone QR transfer, 1-tap same-phone export (XCTrack deep link, `.xctsk`, `.cup`, `.gpx`, `.kml`), and instant offline recall. |

## Roles and workflows

### Mountain XC and adventure

1. **Home-turf XC regular** (*25–40 min drive to a primary XC launch; desktop at home, then phone one-handed in a taxi on degrading cellular*).
   - Opens Mt. Ara on today's daylight window (Gate 1: ground wind, column shear through and above `TOL`, ceiling, hazards).
   - Reads day evolution (Gate 2: early sledder versus full XC window).
   - Scans down-range map fields and TMA/CTR airspace across `11:00–18:00`, then builds a turnpoint task in `RoutePlanner` checking pass clearance and valley headwinds at each leg's arrival hour.
   - Scans a Desktop QR code to open the active route on a phone walking out the door, adjusts a turnpoint one-handed in the taxi, and loads XCTrack or `.xctsk`/`.cup` directly on that phone.

2. **Unsupported vol-biv pilot** (*multi-day alpine line such as NZ South Island; mobile-only, bright glare, battery-constrained, alternating between Wi-Fi, 1-bar cellular, and zero signal*).
   - Stashes a 150 km corridor offline on Wi-Fi, verifying high-resolution regional WRF, multi-day outlook, DEM terrain, and airspace coverage.
   - Evaluates `08:30–12:30` on launch for early gust blow-out versus inversion break, checking `Sounding` and `Windgram` for foehn, wave, or shear.
   - Threads afternoon convergence lines against stepped CTR/CTA airspace ceilings.
   - Compares landing high at `16:00` versus low at `18:30` by dropping a pin on an uncatalogued ridge saddle to check today's evening landing wind, tomorrow's `09:00` wind against DEM-estimated slope facing, and tomorrow's bailout `Glide` to a road; recalls all three offline at camp.

3. **Multi-site club commuter** (*1.5–2.5 h drive to 4–6 launches facing different aspects; PG and HG; work desktop `T−5d..T−1d`, then phone in the car*).
   - Tracks 5-day outlook shifts and `Models` wind-direction agreement before committing vacation time (and 25-minute HG rigging).
   - Compares 4–6 saved launches at the same afternoon hours on light-and-variable or shifting days, including afternoon valley LZ wind switches and gusts for HG landings.
   - Shares a launch or route link to a 100-pilot WhatsApp or Telegram group with clear Open Graph metadata and exact site/hour landing state.
   - Checks live weather stations against the current-hour forecast before the highway fork to spot early wind switches or over-forecast gusts.

4. **Dawn-patrol hike and fly mountaineer** (*800–1,500 m climb to an uncatalogued peak; small wing `6.5:1–8:1`; cold thumbs and 0–1 bars on a crest*).
   - Searches a peak or drops a pin on a sharp ridge crest, verifying true DEM summit elevation and DEM-estimated launch sectors.
   - Scrubs `06:00–11:00` adjacent to sunrise to pinpoint the gust or lee-sink cutoff hour.
   - Checks `Glide` at degraded glide ratio and extra sink around valley doglegs to the trailhead parking lot and saves the point offline.

5. **Visiting road-tripper** (*campervan or flying holiday across an unfamiliar 300 km region with dozens of unknown sites*).
   - Scrubs 3 days of `Stars`, `Climb`, clouds, rain, and wind at regional zoom to find a dry, sheltered pocket.
   - Zooms into 20–40 launches and visually identifies which pins meet wind-sector, gust, and hazard checks at the displayed hour across any active map `Field`.
   - Compares 2–3 green finalists for vertical drop, airspace, ParaglidingEarth notes, and Google Maps driving pins.

### Local air-time, instruction, and commercial operations

6. **Single-hill bookmarker** (*P2–P3 recreational pilot or after-work local staying within glide of the main LZ; 95% mobile via `/launches/<slug>` bookmark*).
   - Checks launch wind-sector fit, wind-to-gust spread, low-level shear, and hazard badges at a glance.
   - Separates rowdy midday `4★` XC thermals (`> 3 m/s` climbs, punchy gusts) from smooth `1–2★` late-afternoon glass-off windows.
   - Opens `Glide` from the launch page to verify arrival margin at the official LZ against afternoon valley headwinds.

7. **Flight school instructor** (*coordinating 10–15 students at `19:00` or `05:30` for dawn sledders and flatland kiting*).
   - Hunts calm `0–1★` windows (`06:00–10:30` and `17:00–20:00`) with surface wind `< 15 km/h`, gusts `< 20 km/h`, climb `< 1.2 m/s`, and zero squall risk.
   - Identifies the exact hour thermal mixing breaks the morning inversion on the `Windgram` and `Sounding`.
   - Checks a saved flatland park pin for steady kiting wind when the hill blows out, and shares the `Windgram` to students to illustrate low-level shear.

8. **Commercial tandem pilot** (*5–7 passenger slots per day between `08:30` and `17:00`; fixed mountain launch and fixed passenger LZ*).
   - Checks whether LCL or stratus puts launch inside cloud during morning slots.
   - Evaluates mountain launch wind/gusts beside valley LZ wind/gusts for every booking slot so a calm launch above a blown-out valley floor is caught before passenger shuttles depart.
   - Glances at live station drift and afternoon storm/gust-front timing during 3-second ramp turnarounds.

### Flatland tow, fleet leads, weather analysts, and ground crew

9. **Flatland winch and tow pilot** (*PG and HG road or paddock towing with `300–500 m AGL` release height*).
   - Checks surface wind alignment along the tow strip alongside `0–500 m AGL` wind shear on the `Windgram` and `Sounding` to avoid tow-line lockouts.
   - Finds the trigger hour when thermals at `300 m AGL` sustain a climb from release, then plans a downwind open-distance route along highway retrieve corridors.

10. **Task setter and XC gaggle lead** (*comp task committee or guide briefing 10–60 pilots across EN-B `30 km/h`, comp PG `42 km/h`, and HG `55+ km/h`*).
    - Sets task window open and mandatory land-by cutoff ahead of afternoon storm or gust-front arrival.
    - Stress-tests the route across fast and slow cruise speeds and `+45 min` delayed launches to confirm tail-end pilots clear passes, valley headwinds, hazard intervals, and airspace floors.
    - Distributes the task on a crowded ramp via full-screen XCTrack QR alongside one chat URL and `.xctsk`/`.cup` download covering Android (XCTrack), iOS (Flyskyhy, SeeYou), and HG instruments.

11. **Club weather analyst and post-flight debriefer** (*meteorology lead whose verification drives club trust, inspecting forecasts pre-flight and after sunset*).
    - Audits Skew-T `Sounding` profiles, parent-versus-nested WRF differences, and `Models` disagreement before trusting star ratings.
    - Scrubs backward at `20:00` local time through the same day's `11:00–17:00` hours—including after a newer cycle publishes—to compare the forecast against actual `.igc` flights and file forecast miss reports.

12. **Retrieve driver and ground crew** (*non-flying supporter or rotated-out driver opening a pilot's shared link in the vehicle*).
    - Reads turnpoint sequence and expected arrival hours relative to towns and roads without meteorological clutter.
    - Scrubs afternoon rain, storm marks, and surface wind along the valley and opens turnpoints or LZs directly in Google Maps.

### Newcomers

13. **First-visit pilot from a shared link** (*pilot who has never opened AV Layers, from P2 to XC regular; taps a forum, Facebook, or WhatsApp link to a site, route, or `Windgram` on a mid-range phone at 1-bar with a cold cache*).
    - Reads the linked Gate 1 answer within its budget, with any legend one tap away and no onboarding text.
    - Sees a marginal or unknown day as marginal or unknown, and green only when the checks pass.
    - Finds their own home launch by search or map and bookmarks it.

## Cross-cutting constraints

- **Mixed unit systems.** Pilots combine altitude, distance, wind speed, and climb units across regional aviation and free-flight conventions—for example `ft` airspace ceilings with `m/s` climb and `km` distance in New Zealand, the UK, Canada, and Australia, or `ft`, `mph`, and `m/s` in US paragliding.
- **Ramp legibility and colour vision.** Screens are read one-handed in direct sun through polarized glasses without reading glasses, and roughly 8% of male pilots have red-green colour deficiency. Contrast, font floors, 44 px touch targets ([`DESIGN.md`](../apps/preview/DESIGN.md)), and shape/pattern redundancy (ring, disc, hatch, glyph) carry every safety state without relying on red-versus-green hue alone.
- **Visual-first global comprehension.** Pilots across Latin America, Europe, Asia, and the Caucasus read numbers, unit labels, arrows, wind-sector arcs, and hazard glyphs directly without depending on English idioms ([`AGENTS.md`](../AGENTS.md#ui-text)).
- **Degraded cellular and offline honesty.** Hillside 1-bar cellular stalls requests more often than clean offline mode. Reads bound timeouts, render resident or cached data immediately, and distinguish complete offline packs (forecast, outlook, DEM terrain, airspace) from partial coverage.

## Review seams

Check user-facing changes and roadmap issues against these eleven seams. Each lists the roles the [Pilot panel](review.md#pilot-panel) runs for it.

1. **Gate 1 one-glance column check:** `10 m` wind/gust, launch sector fit, shear through and above `TOL`, cloud-on-launch, `TOL` height, and all hazards read in one view on `/launches/<slug>` and `PointCard`. Roles 1, 4, 6, 8, 13.
2. **Door-to-door state continuity:** transitions across `/launches/<slug>`, map `PointCard`, `Glide`, and `RoutePlanner` keep coordinates, requested UTC instant, model, and units. Roles 1, 3, 6.
3. **Multi-site and launch-plus-LZ comparison:** flipping across 4–6 saved sites or a mountain-launch/valley-LZ pair at one timestamp, and reading launch wind-fit on the map across every active `Field`. Roles 3, 5, 8.
4. **Mellow versus booming air separation:** calm `0–1★` student/glass-off windows read distinctly from strong `4–5★` XC punch and blown-out hazards. Roles 6, 7, 8.
5. **Time-coupled route, airspace, and fleet sensitivity:** coupling map fields and airspace inspection to each route leg's arrival hour, and testing wing-speed and launch-delay sensitivity. Roles 1, 10, 12.
6. **Uncatalogued mountain and flatland tow pins:** true DEM elevation, DEM slope facing, today-evening-landing versus tomorrow-morning-launch inspection, and `0–500 m AGL` tow-corridor shear. Roles 2, 4, 9.
7. **Accountless Desktop-to-Phone QR and same-phone export:** transferring active routes and saved places via QR/URL, editing one-handed on mobile, and loading XCTrack, Flyskyhy, or `.cup` on the same device. Roles 1, 10.
8. **Live observations and post-flight lookback:** surfacing observed-minus-forecast station deltas on the drive and retaining same-day flown daylight hours for evening debriefs. Roles 3, 8, 11.
9. **Unit combinations, ramp legibility, and colour-blind safety:** independent or mixed unit presets, sunlight contrast, 44 px hit areas, and shape-redundant status markers. Roles 2, 4, 6, 8.
10. **1-bar cellular and offline pack resilience:** fast fallback when requests stall and explicit offline readiness across high-resolution models, outlook, DEM, and airspace. Roles 2, 4.
11. **First visit from a shared link:** a site, route, or `Windgram` link opened cold on a phone at 1-bar answers Gate 1 without onboarding text, and a marginal or unknown day never reads as flyable. Roles 6, 12, 13.
