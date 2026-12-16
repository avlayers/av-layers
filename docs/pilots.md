# Pilot workflows

The pilots AV Layers serves, the decisions they make, and the conditions they make them in. This file states needs. The features, components, and layouts that meet them belong to the code and [`DESIGN.md`](../apps/preview/DESIGN.md) and may change freely.

## Scope and invariants

- **Craft and terrain.** Foot-launched and winch-towed paragliding and hang gliding across mountain sites, flatland tow strips, hike and fly summits, vol-biv corridors, tandem operations, school hills, and XC tasks. Coastal laminar ridge soaring and sailplane polar workflows stay out of scope.
- **Accountless continuity.** Nobody signs in. Whatever a pilot set up on one device or sent to a friend opens in the same state elsewhere and survives losing signal.
- **One session.** Wherever a pilot enters and however they move through the app, the place, the time they asked about, the model, and their units stay put.

## Decision gates

Every flight passes through five progressive gates. Earlier gates answer in a single glance; deeper tools stay out of the way until earlier gates pass.

| Gate | Budget | Pilot question | What the answer needs |
|---|---|---|---|
| **0. Outlook** | 10 s | Which day in the next week merits blocking a calendar or booking a slot? | How good each coming day looks, whether that changed since the last run, and how far the models agree. |
| **1. Viable & safe** | 10 s | Can I launch and fly here at this hour, and what could hurt me? | Launch wind and gust against the site's usable directions, wind through and above the top of lift, cloudbase against launch height, and every hazard (rain, storm and gust front, shear, lee, foehn, cloud on launch), in one view. |
| **2. Character & site** | 1–2 min | Which window works (dawn sledder, midday XC, evening glass-off), and which hill fits best? | How the whole flying day evolves at a site, and the same hour compared across nearby sites. |
| **3. Tactical plan** | 5–15 min | Where do transitions, convergences, airspace, glide margins, and landing or camp options line up in time? | Weather, terrain, and airspace along a line at the hour the pilot will be there, across wing speeds and launch times. |
| **4. Reality, share & fly** | 30 s | Does the sky match the forecast, and how fast does the plan reach my group and my instrument? | Observation against forecast for now, a plan others can open as sent, a plan the flight instrument accepts, and all of it available without signal. |

## Roles and workflows

Each role is a person: what drives them, the devices they carry, the moment they give up on AV Layers, and a typical day. The bullets are examples; a reviewer playing the role reasons from the drive and devices to whatever else that pilot would notice.

### Mountain XC and adventure

1. **Home-turf XC regular** (*25–40 min drive to a primary XC launch; plans at home, then one-handed in a taxi on degrading cellular*).
   - *Drives:* personal-best distance and a rare good day spent on the right launch; checks every forecast against their own tracklogs.
   - *Devices:* large desktop monitor the evening before; current flagship phone, iPhone as often as Android; a separate flight instrument that must end up holding the task.
   - *Leaves when:* the plan made at the desk has to be rebuilt on the phone or the instrument.
   - Judges launch, then how the day builds, then conditions and airspace down the intended line at the hours they will be there.
   - Adjusts the plan in the taxi and flies it from the instrument.

2. **Unsupported vol-biv pilot** (*multi-day alpine line; phone only, bright glare, alternating between Wi-Fi, one bar, and no signal*).
   - *Drives:* a committed line flown self-reliantly; counts grams and battery percent.
   - *Devices:* one mid-range phone in power-saving mode at full brightness, a power bank, a satellite messenger, a separate vario; no laptop for days.
   - *Leaves when:* something they saved for offline use turns out to be missing in the mountains.
   - Stores everything a 150 km corridor needs while on Wi-Fi and trusts it for days.
   - Each morning weighs the launch window against wind, wave, and foehn; each afternoon weighs landing high against landing low at places no site list knows: tonight's landing wind, tomorrow morning's wind against the slope's facing, and a glide out to a road.

3. **Multi-site club commuter** (*1.5–2.5 h drive to 4–6 launches facing different aspects; PG and HG; plans at work through the week, then in the car*).
   - *Drives:* never wasting a four-hour round trip or a vacation day; the decision is made in the group chat.
   - *Devices:* locked-down work laptop browser (no installs) on weekdays; a two-to-four-year-old mid-range Android in a car mount; HG pilots add a dedicated vario.
   - *Leaves when:* a forecast flips between runs without showing that it changed.
   - Watches the week firm up, compares the candidate launches and their landing fields at the same hours, and sends the pick to a 100-pilot group, where it says site and hour before anyone opens it.
   - Checks reality against the forecast before the highway fork.

4. **Dawn-patrol hike and fly mountaineer** (*800–1,500 m climb to an uncatalogued peak; small wing; cold thumbs and 0–1 bars on a crest*).
   - *Drives:* summit and flight before work, alone, with margin; every gram and minute counts.
   - *Devices:* compact phone in a chest pocket with a cold battery, operated with gloves; a sports watch for navigation; a clip-on audio vario.
   - *Leaves when:* the answer needs two hands or a string of taps.
   - Needs true terrain and wind at an arbitrary summit, the hour the morning turns gusty or lee, and whether a small wing (glide 6.5–8:1) reaches the car park through sink and valley headwind, around the terrain in between.

5. **Visiting road-tripper** (*campervan or flying holiday across an unfamiliar 300 km region with dozens of unknown sites*).
   - *Drives:* flying every flyable day of a two-week trip in country they do not know.
   - *Devices:* phone on a roaming data cap or local SIM; tablet or laptop on campsite Wi-Fi; hands the destination to a navigation app.
   - *Leaves when:* an unfamiliar region looks empty or site facts are missing.
   - Finds where in the region the next three days are flyable, then which of dozens of launches work at a given hour, then which two or three to drive to.

### Local air-time, instruction, and commercial operations

6. **Single-hill bookmarker** (*P2–P3 recreational pilot or after-work local staying within glide of the main LZ; almost always on a phone, straight to their own hill*).
   - *Drives:* a safe, pleasant hour of airtime after work inside their skill; wants reassurance more than data.
   - *Devices:* phone only: a three-to-five-year-old budget Android or older iPhone, large system font; the same phone is the vario in flight.
   - *Leaves when:* yes or no requires interpreting an expert chart.
   - Needs launch wind, gustiness, and hazards at a glance, strong midday air (climbs above about 3 m/s, punchy gusts) told apart from a smooth evening, and confidence of reaching the landing field against the afternoon valley wind.

7. **Flight school instructor** (*coordinating 10–15 students the evening before or at 05:30*).
   - *Drives:* student safety and a defensible call; a needless cancellation costs income and trust.
   - *Devices:* phone on the hill, tablet for briefings; sends pictures to a student group chat.
   - *Leaves when:* one shareable picture cannot justify the call.
   - Hunts calm windows (wind under about 15 km/h, gusts under 20 km/h, climbs under about 1.2 m/s, no squall risk), the hour the morning inversion breaks, and a fallback ground-handling field.

8. **Commercial tandem pilot** (*5–7 passenger slots per day; fixed launch and fixed passenger LZ*).
   - *Drives:* slots flown per day and passenger safety; reputation rides on never launching into cloud or a gust front.
   - *Devices:* phone in a jacket pocket, gloved, glanced at for three seconds between flights; the booking desk runs a desktop or tablet.
   - *Leaves when:* launch and LZ for the next slot take more than one three-second glance.
   - Needs launch and landing field side by side for every slot, so a calm launch above a blown-out valley is caught before the shuttle leaves, cloud on launch, and the timing of afternoon storms.

### Flatland tow, fleet leads, weather analysts, and ground crew

9. **Flatland winch and tow pilot** (*PG and HG road or paddock towing with 300–500 m AGL release*).
   - *Drives:* getting away from a low release and open distance over flat country.
   - *Devices:* phone on the tow strip; a flight instrument; the winch operator and retrieve car on radio and chat.
   - *Leaves when:* low-level wind and shear are harder to reach than mountain-site answers.
   - Needs wind along the strip and shear through the tow (lockout risk), the hour thermals hold from release height, and a downwind line along retrieve roads.

10. **Task setter and XC gaggle lead** (*comp task committee or guide briefing 10–60 pilots, from 30 km/h school wings to hang gliders at 55 km/h and faster*).
    - *Drives:* a fair, safe, valid task; carries the blame when a gaggle lands under a storm; decides against a briefing clock.
    - *Devices:* laptop on a projector or TV at headquarters, phone on launch; pilots carry every instrument brand on iOS and Android.
    - *Leaves when:* the slowest wing's fate takes a second tool to check.
    - Sets window open and land-by times ahead of weather, stress-tests the route for the slowest wing and a launch 45 minutes late, and gets one task onto everyone's instrument on a crowded launch.

11. **Club weather analyst and post-flight debriefer** (*meteorology lead whose verification drives club trust*).
    - *Drives:* being right, and explaining a miss when wrong.
    - *Devices:* large desktop monitor, keyboard-driven, AV Layers in one tab beside other model viewers.
    - *Leaves when:* a displayed number cannot be traced to a model, level, and valid time.
    - Audits profiles and model disagreement before trusting a rating, and looks back at the forecast as it stood before the flight, after newer runs have arrived.

12. **Retrieve driver and ground crew** (*non-flying supporter opening a pilot's shared link in the vehicle*).
    - *Drives:* finding pilots quickly without getting lost.
    - *Devices:* whatever phone they own in a car mount; the link opens from a chat app, then hands off to a navigation app; never installs anything.
    - *Leaves when:* where and when to meet the pilot is missing from the first screen.
    - Needs where and when, and whether rain or wind will change that, without meteorology.

### Newcomers

13. **First-visit pilot from a shared link** (*pilot who has never opened AV Layers, from P2 to XC regular; taps a link in a forum or chat on a mid-range phone at one bar*).
    - *Drives:* curiosity mixed with scepticism; compares the first screen with the forecast they already trust within a minute.
    - *Devices:* any phone; the link often opens inside a social or chat app's in-app browser.
    - *Leaves when:* the first screen shows something other than what was shared, or needs explaining.
    - Reads the shared answer, sees a marginal or unknown day as marginal or unknown, then looks for their own home launch.

## Cross-cutting constraints

- **Mixed unit systems.** Pilots combine altitude, distance, wind speed, and climb units across regional conventions: `ft` airspace with `m/s` climb and `km` distance in New Zealand, the UK, Canada, and Australia, or `ft`, `mph`, and `m/s` in US paragliding.
- **Ramp legibility and colour vision.** Screens are read one-handed in direct sun through polarized glasses without reading glasses, and roughly 8% of male pilots have red-green colour deficiency. Every safety state survives glare, a gloved thumb, and the loss of hue.
- **Visual-first global comprehension.** Pilots across Latin America, Europe, Asia, and the Caucasus read numbers, units, arrows, and glyphs directly without depending on English idioms ([`AGENTS.md`](../AGENTS.md#ui-text)).
- **Whatever browser opens.** Pilots arrive in the browser their phone or chat app picks. Some discard what a site stored after days without a visit, and in-app browsers keep separate storage and can refuse downloads, installs, and hand-offs to other apps. What a pilot saved survives that or shows that it is gone.
- **Degraded cellular and offline honesty.** One bar on a hillside stalls requests more often than clean offline. The app answers from what it already holds and never presents partial offline data as complete. Complete means forecast, outlook, terrain, and airspace for the area.

## Review seams

The places where pilot needs most often break. Check user-facing changes and roadmap issues against them. Each lists the roles the [Pilot panel](review.md#pilot-panel) starts from.

1. **The one-glance launch answer:** Gate 1 in a single view. Roles 1, 4, 6, 8, 13.
2. **State continuity:** place, time, model, and units survive every move through the app. Roles 1, 3, 6.
3. **Comparison:** several sites, or a launch and its landing field, at one hour. Roles 3, 5, 8.
4. **Mellow versus strong air:** calm student and glass-off windows read distinctly from strong XC conditions and from blown-out ones. Roles 6, 7, 8.
5. **Time along a route:** weather and airspace at each point at the hour the pilot arrives, for slow and fast, early and late. Roles 1, 10, 12.
6. **Places nobody catalogued:** an arbitrary summit, saddle, or tow strip gets true terrain and the same answers as a known site. Roles 2, 4, 9.
7. **Handing a plan on:** from desk to phone, to the group, and onto a flight instrument, without accounts. Roles 1, 3, 10.
8. **Forecast against reality:** live observations beside the forecast now, and the forecast pilots flew on still there to review after landing, after newer runs arrive. Roles 3, 8, 11.
9. **Units, glare, and colour vision:** every unit mix and every safety state, on the ramp. Roles 2, 4, 6, 8.
10. **One bar and offline:** an answer when requests stall, and an honest account of what is held offline. Roles 2, 4.
11. **First visit from a shared link:** opened cold, the shared answer reads without explanation, and a marginal or unknown day never reads as flyable. Roles 6, 12, 13.
