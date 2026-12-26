# Journeys

How a pilot gets from a question to its answer in v2 ([apps/web](../apps/web/README.md)),
by the gates of [pilots.md](pilots.md). The part between the markers is written
by [journeys.test.ts](../apps/web/test/journeys.test.ts), which makes every tap on
a phone with the sample week. It fails if an answer is not on the screen, if
there is no way back, or if this file is out of date. After an intended change:

```sh
pnpm vitest run --project web-app journeys -u
```

## Rules

- One map, one time bar, one pane. The pane is over the lower part of the map,
  and beside it on a wide screen or in landscape.
- A pane opens over the one below it. ‹ goes back one step, X to the map. The
  back gesture of the phone, Escape and dragging the pane down go back too.
- A pane comes back as it was left: page, height, place, time and section of the
  map.
- Layers, altitude, hour, day and search work in every pane. The line of a route,
  its turnpoints and the range of a glide stay on the map under the next pane.
- Buttons are at the same places in every pane: way out top left, search top
  right, 3D and layers bottom right.
- Place, time, layer, altitude and model change only with a tap that is for them,
  as listed under "Changes".

## Where one screen is not enough

| Task | Conflict | In v2 | Left |
|---|---|---|---|
| Choosing a day | Seven days at many launches, but the map shows one hour | Curves of seven days in the time bar for one place, and in the list for every launch | |
| The day at one launch | The windgram has the whole day, the map one hour | The windgram opens over the map, up to the full screen, with one or three days. A drag on it moves the hour of the map. The values at the finger stay above it | |
| Comparing launches | One pane has one launch | The list has all of them at the same hour, the best first. ‹ returns to the launch before | No two windgrams side by side |
| Flying a route | Every point has its own time, the map has one | The map has the time of the wing. A drag on the side view moves both | |
| Another layer during a glide or a route | Layers and map need the same space | The legend stays on the map with every pane, and its arrows change the layer. Layers keeps the range and the line on the map and gives the pane back as it was. Dragged down, a pane keeps only its head | |
| Launch and landing | Two places at the same hour | The landing opens over the launch, ‹ goes back | Not side by side |
| Models and runs | Curves of several models, but the map shows one | Both have a page. The model chosen there is the one of the map | |
| The forecast of yesterday | Two forecasts of the same day | The time bar marks days that are better or worse than in the last run | |

<!-- journeys -->

| Question | Taps | Back |
|---|---|---|
| Which day is good here? | 1 | 0 |
| Which launch on which day? | 2 | 1 |
| Where is it good on that day? | 3 | 2 |
| Which of three days is better here? | 3 | 1 |
| Did the forecast change? | 2 | 1 |
| Do the models agree? | 2 | 1 |
| Can I launch now? | 1 | 1 |
| Why not? | 2 | 1 |
| From when until when? | 1 | 1 |
| How strong is the wind higher up? | 3 | 1 |
| How does the day develop? | 3 | 1 |
| What is the air like at that height and hour? | 3 | 1 |
| Is there an inversion? | 2 | 1 |
| Launch and landing at the same hour? | 3 | 1 |
| How far does the glide reach? | 3 | 2 |
| Thermals over the range? | 3 | 2 |
| Cloud base over the range? | 5 | 2 |
| Which line, and when am I where? | 5 | 1 |
| How is the air where I will be? | 8 | 1 |
| Is there airspace on the way? | 5 | 1 |
| Which hill is this, and does it glide out? | 2 | 2 |
| Where are the ridges and the lee? | 3 | 2 |
| How does the group get it? | 2 | 2 |
| How does the task get on my instrument? | 5 | 1 |
| Where does the driver meet me? | 6 | 3 |

## Screens

```mermaid
flowchart LR
  s0["Map"]
  s1["Launches"]
  s2["Launch"]
  s3["Launch: Windgram"]
  s4["Launch: Runs"]
  s5["Launch: Models"]
  s6["Layers"]
  s7["Launch: Sounding"]
  s8["Glide"]
  s9["Route"]
  s10["Share"]
  s11["Route: Export"]
  s12["Pickup"]
  s0 -->|Launches| s1
  s1 -->|Seegrube| s2
  s0 -->|Elfer on the map| s2
  s2 -->|Windgram| s3
  s2 -->|Previous model runs| s4
  s2 -->|Models| s5
  s0 -->|Layers| s6
  s2 -->|Sounding| s7
  s2 -->|Glide| s8
  s8 -->|Layers| s6
  s6 -->|Back| s8
  s0 -->|Route planner| s9
  s9 -->|Forecast here| s2
  s7 -->|Back| s9
  s2 -->|Share| s10
  s9 -->|Export| s11
  s9 -->|Share| s10
  s10 -->|Pickup| s12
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

### Which of three days is better here?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Windgram | Map › Launch: Windgram |  |  |
| 3 days | Map › Launch: Windgram | Three days side by side, on one scale |  |

3 taps, 1 tap back: Map.

### Did the forecast change?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Previous model runs | Map › Launch: Runs | The day in the last five runs |  |

2 taps, 1 tap back: Map.

### Do the models agree?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Models | Map › Launch: Models | The day in each model, with lift and gusts in one chart |  |

2 taps, 1 tap back: Map.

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
| Windgram | Map › Launch: Windgram | Climb, wind and cloud for every hour and height |  |
| Hours to 15 | Map › Launch: Windgram | The values of that hour, and the map at it | time 15:00 |

3 taps, 1 tap back: Map.

### What is the air like at that height and hour?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Windgram | Map › Launch: Windgram |  |  |
| Hour and height on the windgram | Map › Launch: Windgram | Height, wind, temperature, dew point and climb, also after the touch | time 15:00 |

3 taps, 1 tap back: Map.

### Is there an inversion?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Sounding | Map › Launch: Sounding | Temperature and dew point by height |  |

2 taps, 1 tap back: Map.

### Launch and landing at the same hour?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Landing field on the map | Map › Launch › Launch | Wind and gusts at the landing | place Neder-Gemoch |
| Back | Map › Launch | The launch as it was | place Elfer |

3 taps, 1 tap back: Map.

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
| Next layer | Map › Launch › Glide | The range over the next layer, and its scale | layer climb |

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
| Forecast here | Map › Route › Launch | The forecast of the place at the time of arrival | place Medrazer Stille |
| Sounding | Map › Route › Launch: Sounding |  |  |
| Back | Map › Route | The route as it was | place |

8 taps, 1 tap back: Map.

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
| Long press on the map | Map › Launch | Forecast of any place | place Volderau |
| Glide | Map › Launch › Glide | The range from there |  |

2 taps, 2 taps back: Launch, Map.

### Where are the ridges and the lee?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| 3D view | 3D › Launch | Slopes, wind, lift, cloud and airspace from the side |  |
| View from launch | 3D › Launch |  |  |

3 taps, 2 taps back: 3D, Map.

## Reality, share and fly

### How does the group get it?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Elfer on the map | Map › Launch | Verdict, wind and gusts at the launch, lift, cloud | place Elfer |
| Share | Share | A picture and a link with place, hour and limits |  |

2 taps, 2 taps back: Launch, Map.

### How does the task get on my instrument?

| Tap | Screen | Answer | Changes |
|---|---|---|---|
| Route planner | Map › Route |  |  |
| Start on the map | Map › Route |  |  |
| Turnpoint on the map | Map › Route | Side view, time at every turnpoint, reasons on the line |  |
| Turnpoint on the map | Map › Route |  |  |
| Export | Map › Route: Export | QR code for XCTrack, files for all others |  |

5 taps, 1 tap back: Map.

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
