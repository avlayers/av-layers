# Journeys

How a pilot gets from a question to its answer in v2 ([apps/web](../apps/web/README.md)),
by the gates of [pilots.md](pilots.md). The part between the markers is written
by [journeys.test.ts](../apps/web/test/journeys.test.ts), which makes every tap on
a phone with the sample week. It fails if an answer is not on the screen, if
there is no way back, or if this file is out of date. The sample fills the
[gaps](../packages/feed/src/gaps.ts) of the live app: live v2 cannot save offline
areas yet, and its map layers end with the model's map hours. After an intended
change:

```sh
pnpm vitest run --project web-app journeys -u
```

## Rules

- Each question starts on the map on a 390 × 844 phone. A tap, long press or
  continuous drag counts once. Charts is the up arrow in the launch header.
  On the first visit it opens the windgram and reveals the other tabs. On a
  narrow phone without the arrow, drag the pane up.
- Each question below has one view, and a screen has one button for each action.
  The test fails for a pane or a page that no question needs, so a new one starts
  with its question in [journeys.ts](../apps/web/test/journeys.ts).
- One map, one time bar, one pane. The pane is over the lower part of the map,
  and on its right side on a wide screen or in landscape.
- A wide screen starts with the map and the time bar. The list of launches opens
  and closes on the left, and loads nothing while it is closed.
- A pane opens over the one below it. ‹ goes back one step, X to the map. The
  back gesture of the phone, Escape and dragging the pane down go back too.
  Another launch replaces the open one, so X leads from the last of many to the
  map.
- A pane comes back as it was left: page, height, place, time and section of the
  map.
- Layers, altitude, hour, day and search work in every pane. The line of a route,
  its turnpoints and the range of a glide stay on the map under the next pane.
- Buttons are at the same places in every pane: way out top left, search top
  right, 3D and layers bottom right. On a wide screen launches, settings and
  search are top left, everything else top right, and the way out is in the head
  of the pane.
- Place, time, layer, altitude and model change only with a tap that is for them,
  as listed under "Changes".

## Where one screen is not enough

| Task | Conflict | In v2 | Left |
|---|---|---|---|
| Choosing a day | Seven days at many launches, but the map shows one hour | Curves of seven days in the time bar for one place, and in the list for every launch | |
| The day at one launch | The windgram has the whole day, the map one hour | The windgram opens over the map, up to the full screen, with one or three days. A drag on it moves the hour of the map. The values at the finger stay above it | |
| Comparing launches | One pane has one launch | The list has all of them at the same hour, the best first. A tap on another mark changes the launch and keeps page and hour | No two windgrams side by side |
| Flying a route | Every point has its own time, the map has one | The map has the time of the wing. A drag on the side view moves both | |
| Another layer during a glide or a route | Layers and map need the same space | The legend stays on the map with every pane that leaves room for it, and a swipe over it changes the layer. Layers keeps the range and the line on the map and gives the pane back as it was. Dragged down, a pane keeps only its head | |
| Launch and landing | Two places at the same hour | A tap on the landing, and one on the mark of the launch, keep the hour | Not side by side |
| Models and runs | Curves of several models, but the map shows one | Both have a page. The model chosen there is the one of the map | |
| The forecast of yesterday | Two forecasts of the same day | The time bar marks days that are better or worse than in the last run | |

<!-- journeys -->

| Question | View | Taps | Back |
|---|---|---|---|
| Which day is good here? | Map | 1 | 0 |
| Which launch on which day? | Launches | 2 | 1 |
| Where is it good on that day? | Launch | 3 | 2 |
| Where is the lift, and how strong is it? | Map | 1 | 0 |
| Which of three days is better here? | Launch: Windgram | 3 | 1 |
| Did the forecast change? | Launch: Runs | 3 | 1 |
| Do the models agree? | Launch: Models | 3 | 1 |
| Can I launch now? | Launch | 1 | 1 |
| Why not? | Launch | 2 | 1 |
| What does this sign mean? | Guide | 3 | 2 |
| From when until when? | Launch | 1 | 1 |
| How strong is the wind higher up? | Layers | 3 | 1 |
| How does the day develop? | Launch: Windgram | 3 | 1 |
| What is the air like at that height and hour? | Launch: Windgram | 3 | 1 |
| What are the numbers of an hour? | Launch: Meteogram | 3 | 1 |
| Is there an inversion? | Launch: Sounding | 3 | 1 |
| Launch and landing at the same hour? | Launch | 3 | 1 |
| Where is that launch, and how do I get there? | Launch: Info | 4 | 1 |
| How far does the glide reach? | Glide | 3 | 2 |
| Thermals over the range? | Glide | 3 | 2 |
| Cloud base over the range? | Glide | 5 | 2 |
| Which line, and when am I where? | Route | 5 | 1 |
| How is the air where I will be? | Route | 8 | 1 |
| Which of my routes works today? | Route: Saved | 3 | 1 |
| How far can I fly cross-country today? | Layers | 2 | 1 |
| Which XC task works from here? | Route | 3 | 1 |
| Is there wave above the route? | Route: Wave | 6 | 1 |
| How high may I fly here? | Airspace | 3 | 2 |
| Is there airspace on the way? | Route | 5 | 1 |
| Which hill is this, and does it glide out? | Glide | 2 | 2 |
| Where are the ridges and the lee? | Launch | 3 | 2 |
| How does the group get it? | Share | 2 | 2 |
| What does somebody see who gets my link? | Launch | 2 | 1 |
| What works without signal? | Offline area | 3 | 1 |
| How does the task get on my instrument? | Route: Export | 6 | 1 |
| Where does the driver meet me? | Pickup | 6 | 3 |

## Screens

```mermaid
flowchart LR
  s0["Map"]
  s1["Launches"]
  s2["Launch"]
  s3["Launch: Windgram"]
  s4["Launch: Runs"]
  s5["Launch: Models"]
  s6["Guide"]
  s7["Layers"]
  s8["Launch: Meteogram"]
  s9["Launch: Sounding"]
  s10["Search"]
  s11["Launch: Info"]
  s12["Glide"]
  s13["Route"]
  s14["Route: Saved"]
  s15["Route: XC"]
  s16["Route: Legs"]
  s17["Route: Wave"]
  s18["Airspace"]
  s19["Share"]
  s20["Shared"]
  s21["Settings"]
  s22["Offline"]
  s23["Offline area"]
  s24["Route: Export"]
  s25["Pickup"]
  s0 -->|Launches| s1
  s1 -->|Seegrube| s2
  s0 -->|Elfer on the map| s2
  s2 -->|Charts| s3
  s3 -->|Previous model runs| s4
  s3 -->|Models| s5
  s3 -->|Symbols| s6
  s0 -->|Layers| s7
  s3 -->|Meteogram| s8
  s3 -->|Sounding| s9
  s0 -->|Search| s10
  s10 -->|Seegrube| s2
  s3 -->|Info| s11
  s2 -->|Glide| s12
  s12 -->|Layers| s7
  s7 -->|Back| s12
  s0 -->|Route planner| s13
  s13 -->|Forecast here| s3
  s9 -->|Back| s13
  s13 -->|Saved routes| s14
  s14 -->|Stubai and back| s13
  s13 -->|XC tasks| s15
  s15 -->|FAI triangle| s13
  s13 -->|Legs| s16
  s16 -->|Wave| s17
  s3 -->|Munich TMA| s18
  s2 -->|Share| s19
  s0 -->|Link in a chat| s20
  s20 -->|Open the map| s2
  s0 -->|Settings| s21
  s21 -->|Offline areas| s22
  s22 -->|Add area| s23
  s16 -->|Export| s24
  s13 -->|Share| s19
  s19 -->|Pickup| s25
```

## Outlook

### Which day is good here?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| – | Map | Seven curves: height of the lift, colour of the climb, red line for wind over the limit |  |
| Saturday 15 | Map | The map and the launches at the same hour of that day | time Sat 13:00 |

1 tap, 0 taps back.

### Which launch on which day?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Launches | Map › Launches | Launches in view, the best first |  |
| 7 days | Map › Launches | Seven days of every launch |  |

2 taps, 1 tap back: Map.

### Where is it good on that day?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Saturday 15 | Map |  | time Sat 13:00 |
| Launches | Map › Launches | Launches in view, the best first, with the hours of that day |  |
| Seegrube | Map › Launches › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Seegrube |

3 taps, 2 taps back: Launches, Map.

### Where is the lift, and how strong is it?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| – | Map | Top of the lift in colour, with convergence lines and wind |  |
| Swipe over the legend | Map | Climb rate in colour | layer climb |

1 tap, 0 taps back.

### Which of three days is better here?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| 3 days | Map › Launch: Windgram | Three days side by side, on one scale |  |

3 taps, 1 tap back: Map.

### Did the forecast change?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Previous model runs | Map › Launch: Runs | The day in the last five runs |  |

3 taps, 1 tap back: Map.

### Do the models agree?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Models | Map › Launch: Models | The day in each model, with lift and gusts in one chart |  |

3 taps, 1 tap back: Map.

## Viable and safe

### Can I launch now?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |

1 tap, 1 tap back: Map.

### Why not?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Friday 14 | Map |  | time Fri 13:00 |
| Elfer on the map | Map › Launch | The reason beside the verdict | place Elfer |

2 taps, 1 tap back: Map.

### What does this sign mean?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Symbols | Guide | Every line and sign of the windgram, with examples |  |

3 taps, 2 taps back: Launch: Windgram, Map.

### From when until when?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| – | Map › Launch | Hours in limits of every day |  |

1 tap, 1 tap back: Map.

### How strong is the wind higher up?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Altitude column to 3,000 m | Map |  | altitude 3000 m |
| Layers | Map › Layers |  |  |
| Values on the map | Map › Layers | Speed at places all over the map |  |

3 taps, 1 tap back: Map.

## Character and site

### How does the day develop?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram | Climb, wind and cloud for every hour and height |  |
| Hours to 15 | Map › Launch: Windgram | The values of that hour, and the map at it | time 15:00 |

3 taps, 1 tap back: Map.

### What is the air like at that height and hour?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Hour and height on the windgram | Map › Launch: Windgram | Height, wind, temperature, dew point and climb, also after the touch | time 15:00 |

3 taps, 1 tap back: Map.

### What are the numbers of an hour?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Meteogram | Map › Launch: Meteogram | Climb, wind, gusts, cloud, rain and temperature by the hour |  |

3 taps, 1 tap back: Map.

### Is there an inversion?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Charts | Map › Launch: Windgram |  |  |
| Sounding | Map › Launch: Sounding | Temperature and dew point by height |  |

3 taps, 1 tap back: Map.

### Launch and landing at the same hour?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Landing field on the map | Map › Launch | Wind and gusts at the landing | place Neder-Gemoch |
| Elfer on the map | Map › Launch | The launch at the same hour | place Elfer |

3 taps, 1 tap back: Map.

### Where is that launch, and how do I get there?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Search | Search | The nearest launches, and all others by name |  |
| Seegrube | Map › Launch |  | place Seegrube |
| Charts | Map › Launch: Windgram |  |  |
| Info | Map › Launch: Info | Directions, height, launch sectors, sunset |  |

4 taps, 1 tap back: Map.

## Tactical plan

### How far does the glide reach?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Glide | Map › Launch › Glide | The range on the map, with arrival heights |  |
| Landing field on the map | Map › Launch › Glide | Arrival height and the terrain below the path |  |

3 taps, 2 taps back: Launch, Map.

### Thermals over the range?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Glide | Map › Launch › Glide |  |  |
| Swipe over the legend | Map › Launch › Glide | The range over the next layer, and its scale | layer climb |

3 taps, 2 taps back: Launch, Map.

### Cloud base over the range?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Glide | Map › Launch › Glide |  |  |
| Layers | Map › Launch › Glide › Layers | The range stays on the map |  |
| Cloud base | Map › Launch › Glide › Layers |  | layer base |
| Back | Map › Launch › Glide | The glide as it was, over the new layer |  |

5 taps, 2 taps back: Launch, Map.

### Which line, and when am I where?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Play | Map › Route | The wing flies the route, with time, height, wind and climb at every place |  |

5 taps, 1 tap back: Map.

### How is the air where I will be?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Along the side view | Map › Route | Height, wind and climb at that point and time |  |
| Forecast here | Map › Route › Launch: Windgram | The forecast of the place at the time of arrival | place Medrazer Stille |
| Sounding | Map › Route › Launch: Sounding |  |  |
| Back | Map › Route | The route as it was | place |

8 taps, 1 tap back: Map.

### Which of my routes works today?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Saved routes | Map › Route: Saved | Every saved route with its length and its verdict |  |
| Stubai and back | Map › Route |  |  |

3 taps, 1 tap back: Map.

### How far can I fly cross-country today?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Layers | Map › Layers |  |  |
| XC reach | Map › Layers | Reachable XC distance in colour, with task and wing options | layer xc |

2 taps, 1 tap back: Map.

### Which XC task works from here?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| XC tasks | Map › Route: XC | Suggested FAI, flat, out & return and open tasks |  |
| FAI triangle | Map › Route | Route profile and per-leg times on the map |  |

3 taps, 1 tap back: Map.

### Is there wave above the route?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Legs | Map › Route: Legs |  |  |
| Wave | Map › Route: Wave | Rising and sinking air across the ridges up to 6,000 m |  |

6 taps, 1 tap back: Map.

### How high may I fly here?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Launch near an airport | Map › Launch |  | place Aying |
| Charts | Map › Launch: Windgram | Floor of the airspace as a line over the lift |  |
| Munich TMA | Map › Launch › Airspace | Floor and ceiling over the terrain |  |

3 taps, 2 taps back: Launch: Windgram, Map.

### Is there airspace on the way?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Airspace | Map › Route | Airspace on the map and in the side view |  |

5 taps, 1 tap back: Map.

### Which hill is this, and does it glide out?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Long press or right click on the map | Map › Launch | Forecast of any place | place 47.090°, 11.190° |
| Glide | Map › Launch › Glide | The range from there |  |

2 taps, 2 taps back: Launch, Map.

### Where are the ridges and the lee?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| 3D view | 3D › Launch | Slopes, wind, lift, cloud and airspace from the side |  |
| View from launch | 3D › Launch |  |  |

3 taps, 2 taps back: Launch, Map.

## Reality, share and fly

### How does the group get it?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Share | Share | A picture and a link with place, hour and limits |  |

2 taps, 2 taps back: Launch, Map.

### What does somebody see who gets my link?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Link in a chat | Shared | Verdict, picture, hours and limits, before the map loads | place Elfer, layer call |
| Open the map | Map › Launch | The launch on the map |  |

2 taps, 1 tap back: Map.

### What works without signal?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Settings | Settings |  |  |
| Offline areas | Offline | Saved areas with their age and size |  |
| Add area | Map › Offline area | The section of the map to save, and its size |  |

3 taps, 1 tap back: Map.

### How does the task get on my instrument?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Legs | Map › Route: Legs |  |  |
| Export | Map › Route: Export | QR code for XCTrack, files for all others |  |

6 taps, 1 tap back: Map.

### Where does the driver meet me?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Share | Share |  |  |
| Pickup | Pickup | Landing, time and directions |  |

6 taps, 3 taps back: Share, Route, Map.

<!-- /journeys -->
