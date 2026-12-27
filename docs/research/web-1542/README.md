# Web comparison for [#1542](https://github.com/avlayers/av-layers/pull/1542)

Compare the two apps with the same link on a phone (390 × 844) and desktop (1280 × 800).
Select a picture to read it at full size. Fix comparisons cover a 320 × 568 phone and a 1280 × 800 desktop.

## Conditions

Built apps with the local [Alpine forecast](../../../scripts/fixtures/alps.ts) and synthetic terrain.
The clock is set to 13:00 Europe/Vienna on 28 December 2026. Height reference MSL, model Auto.
The v1 offline fixture suppresses its catalogue and basemap. Its pin reports winds near 1,510 m
model ground. The v2 launch is Neustift–Elfer at 1,790 m. The 2,240 m on its map is the top
of lift. The Models link opens the Windgram in the single-model v1 fixture.

These are layout and decision checks. Compare forecast values at matching heights using the
[Alpine integration tests](../../../scripts/alps.integration.test.ts). For live data, run
`pnpm compare` as described in [the swap guide](../../swap.md#comparing).

## Top of lift

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Top of lift · phone · v1](phone-map-v1.jpg) | ![Top of lift · phone · v2](phone-map-v2.jpg) |
| Desktop | ![Top of lift · desktop · v1](desktop-map-v1.jpg) | ![Top of lift · desktop · v2](desktop-map-v2.jpg) |

## Launch

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Launch · phone · v1](phone-launch-v1.jpg) | ![Launch · phone · v2](phone-launch-v2.jpg) |
| Desktop | ![Launch · desktop · v1](desktop-launch-v1.jpg) | ![Launch · desktop · v2](desktop-launch-v2.jpg) |

## Windgram

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Windgram · phone · v1](phone-windgram-v1.jpg) | ![Windgram · phone · v2](phone-windgram-v2.jpg) |
| Desktop | ![Windgram · desktop · v1](desktop-windgram-v1.jpg) | ![Windgram · desktop · v2](desktop-windgram-v2.jpg) |

## Models link

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Models link · phone · v1](phone-models-v1.jpg) | ![Models link · phone · v2](phone-models-v2.jpg) |
| Desktop | ![Models link · desktop · v1](desktop-models-v1.jpg) | ![Models link · desktop · v2](desktop-models-v2.jpg) |

## Glide

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Glide · phone · v1](phone-glide-v1.jpg) | ![Glide · phone · v2](phone-glide-v2.jpg) |
| Desktop | ![Glide · desktop · v1](desktop-glide-v1.jpg) | ![Glide · desktop · v2](desktop-glide-v2.jpg) |

## Route

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Route · phone · v1](phone-route-v1.jpg) | ![Route · phone · v2](phone-route-v2.jpg) |
| Desktop | ![Route · desktop · v1](desktop-route-v1.jpg) | ![Route · desktop · v2](desktop-route-v2.jpg) |

## Ridge

| Device | v1 | v2 |
|---|---|---|
| Phone | ![Ridge · phone · v1](phone-ridge-v1.jpg) | ![Ridge · phone · v2](phone-ridge-v2.jpg) |
| Desktop | ![Ridge · desktop · v1](desktop-ridge-v1.jpg) | ![Ridge · desktop · v2](desktop-ridge-v2.jpg) |

## Narrow phone fixes

| View | Before | After |
|---|---|---|
| Info without weather | ![Info without weather · before](info-before.png) | ![Info without weather · after](info-after.png) |
| AGL legend | ![AGL legend · before](height-before.png) | ![AGL legend · after](height-after.png) |

## Inventory

Jobs follow [the journeys](../../journeys.md) in order. A gesture counts once. A reading step is a populated Answer row, including any visible before a tap. The counts measure the path to the answer, excluding backtracking. Role and seam numbers follow [Pilot workflows](../../pilots.md).

| Gate | Job | Roles | Seams | v2 taps | Read steps |
|---|---|---|---|---:|---:|
| 0 | Which day is good here? | 6,1,3 | 2,4 | 1 | 2 |
| 0 | Which launch on which day? | 3,5 | 3 | 2 | 2 |
| 0 | Where is it good on that day? | 3,5 | 2,3 | 3 | 2 |
| 0 | Where is the lift, and how strong is it? | 1,9 | 2,9 | 1 | 2 |
| 0 | Which of three days is better here? | 3,5,6 | 2,4 | 3 | 2 |
| 0 | Did the forecast change? | 3,11 | 8 | 3 | 2 |
| 0 | Do the models agree? | 1,3,11 | 2,8 | 3 | 2 |
| 1 | Can I launch now? | 6,1,4,8,13 | 1,4,9,11 | 1 | 1 |
| 1 | Why not? | 6,7,8,13 | 1,4,9 | 2 | 1 |
| 1 | What does this sign mean? | 6,13 | 9,11 | 3 | 2 |
| 1 | From when until when? | 6,4,7,8 | 1,4 | 1 | 2 |
| 1 | How strong is the wind higher up? | 4,9,11 | 2,6,9 | 3 | 1 |
| 2 | How does the day develop? | 1,6,7,8 | 2,4 | 3 | 3 |
| 2 | What is the air like at that height and hour? | 4,9,11 | 2,6,9 | 3 | 2 |
| 2 | What are the numbers of an hour? | 6,7,8,11 | 2,4 | 3 | 2 |
| 2 | Is there an inversion? | 7,11 | 2,4 | 3 | 2 |
| 2 | Launch and landing at the same hour? | 3,5,6,8 | 2,3 | 3 | 3 |
| 2 | Where is that launch, and how do I get there? | 4,5,13 | 2,7 | 4 | 2 |
| 3 | How far does the glide reach? | 2,4,6 | 2,6 | 3 | 3 |
| 3 | Thermals over the range? | 1,2,4 | 2,6 | 3 | 2 |
| 3 | Cloud base over the range? | 1,2,4 | 2,6 | 5 | 3 |
| 3 | Which line, and when am I where? | 1,10 | 2,5 | 5 | 2 |
| 3 | How is the air where I will be? | 1,10,11 | 2,5 | 8 | 4 |
| 3 | Which of my routes works today? | 1,10 | 2,5 | 3 | 1 |
| 3 | Is there wave above the route? | 1,2,10 | 2,5 | 6 | 2 |
| 3 | How high may I fly here? | 1,10 | 2,9 | 3 | 2 |
| 3 | Is there airspace on the way? | 1,10 | 2,5,9 | 5 | 2 |
| 3 | Which hill is this, and does it glide out? | 2,4,9 | 6 | 2 | 2 |
| 3 | Where are the ridges and the lee? | 1,2,4 | 1,6,9 | 3 | 2 |
| 4 | How does the group get it? | 1,3,7,10 | 7 | 2 | 2 |
| 4 | What does somebody see who gets my link? | 6,13 | 2,9,11 | 2 | 2 |
| 4 | What works without signal? | 2,4 | 10 | 3 | 2 |
| 4 | How does the task get on my instrument? | 1,9,10 | 7 | 6 | 2 |
| 4 | Where does the driver meet me? | 12,10 | 5,7,11 | 6 | 2 |

### Path comparison

Counts are gestures / reading steps from the map on a fresh phone. One reading step groups the information for one answer, following the Answer column of docs/journeys.md. A long press or drag counts once. v1 counts reconstruct paths from visible controls and their handlers. v2 counts come from the sample week journeys. Paired renders check the destinations, separately from the sample. No timing study was performed.

| Gate | Decision | v1 | v2 | Route to the answer |
|---|---|---:|---:|---|
| 0 | Choose another day | 1/2 | 1/2 | Inspect outlook, pick day, read map |
| 0 | Three days at one launch | 2/2 | 3/2 | Launch → Windgram opens three days in v1. Launch → Charts → 3 days in v2 |
| 0 | Models at one launch | 3/2 | 3/2 | Launch → More → Models in v1. Launch → Charts → Models in v2 |
| 1 | Launch now | 1/1 | 1/1 | Tap the site, inspect the card |
| 1 | Daily window | 1/2 | 1/2 | Read the hour and then the strip |
| 2 | Inspect an hour on the chart | 3/2 | 3/2 | Launch → Windgram or Charts → touch hour and height |
| 2 | Sounding or Meteogram | 2/2 | 3/2 | Direct icons in v1. Via Charts in v2 |
| 3 | Glide to a point | 3/3 | 3/3 | Inspect launch, glide range, destination margin |
| 3 | Three-point route profile | 5/1 | 4/1 | v1 fresh planner, drag both seeded ends, long press third point, lift sheet. v2 fresh planner and three points. Play adds a gesture and a read in v2 |
| 4 | Share a site | 3/2 | 2/2 | Launch → More → Share in v1. Launch → Share in v2 |

v1 references are apps/preview/src/app/startup.ts:191, features/point/point-actions.ts:17–22, features/point/point-card.tsx:373–389 and features/route/route-planner.tsx:85,676–680. The route example assumes no saved line and three particular points, all in view. The driver receives place, time and Directions on opening the v2 pickup link with no further taps. v1 has no equivalent pickup screen.

## Desktop fixes

| View | Before | After |
|---|---|---|
| First visit via route link | ![First visit via route link before](route-before.jpg) | ![First visit via route link after](desktop-route-v2.jpg) |
| Windsock and altitude scale | ![Windsock and altitude scale before](windgram-before.jpg) | ![Windsock and altitude scale after](desktop-windgram-v2.jpg) |
