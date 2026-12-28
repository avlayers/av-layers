# AV Layers and other soaring forecasts

AV Layers is a free, open-source forecast map for paraglider and hang glider
pilots, with no ads or accounts.

Checked 2026-12-28, except where a page gives another date.
[Report a wrong fact](https://github.com/avlayers/av-layers/issues/new).

Head to head · [Windy](windy.md) · [meteoblue](meteoblue.md) ·
[SkySight, XC Skies, Airmass and Meteo-Parapente](soaring-apps.md) ·
[Fickle Sports and GlideOrNot](site-finders.md).

| AV Layers · WRF-NZ Alps 1.5 km | Windy · ECMWF 9 km, free tier |
|---|---|
| ![AV Layers dry thermal top over Wānaka and Queenstown, 16:00 Tue 29 Dec](img/av-nz-dry-top.webp) | ![Windy Thermals over Wānaka and Queenstown, 16:00 Tue 29 Dec](img/windy-nz-thermals.webp) |

Thermal tops over Wānaka and Queenstown, 16:00 NZDT, Tue 29 Dec. The 1.5 km
run covers the central Southern Alps. Where no regional model runs, AV Layers
uses GFS 28 km, as in the
[Governador Valadares pairs](windy.md#same-place-same-hour). Windy: source
windy.com. AV Layers: basemap © OpenStreetMap contributors, OpenMapTiles,
OpenFreeMap; terrain Mapterhorn; launches ParaglidingEarth.

## Which one for you

| Pilot | Best fit | Why |
|---|---|---|
| Club pilot: which hours at my launch | AV Layers; Burnair in Switzerland | AV Layers: stars by the hour and the forecast wind against the launch's sectors, on one card. Burnair: today's launch forecast free, with live wind and webcams |
| Which of my sites this week | Fickle Sports, GlideOrNot; AV Layers v2 | Fickle Sports: sites within a drive, ranked by day. GlideOrNot: sites within 320 km that fit your limits, with email alerts. [AV Layers v2](https://www.windmark.app/v2/): launches in view, best first, against your limits |
| Local flying, North America | AV Layers; SkySight, XC Skies, Airmass | AV Layers: RRFS 3 km and HRDPS 2.5 km, free. SkySight: its own 1–2 km model (paid). XC Skies: HRRR and RRFS 3 km. Airmass: HRRR 3 km and HRDPS 2.5 km |
| Local flying, Alps | AV Layers, Meteo-Parapente, Soaringmeteo, Airmass, XC Skies, SkySight, Burnair | AV Layers: ICON-CH1 1 km for 33 h, then ICON-CH2 2 km. Meteo-Parapente: ICON-CH1, ICON-CH2, ICON-D2 and AROME. Soaringmeteo: WRF 2 km, free. Airmass: ICON-CH1, ICON-D2 and AROME. XC Skies: ICON-D2 and AROME. SkySight: 1–2 km (paid). Burnair: valley winds (paid) |
| Local flying, rest of Europe | Meteo-Parapente, SkySight, RASP UK | 1–2.5 km models. AV Layers runs ICON-EU 7 km here |
| XC, next 3 days | AV Layers, SkySight, Airmass | AV Layers: XC reach for four wing classes, suggested tasks, and the forecast at arrival along a route. SkySight and Airmass Pro: XC speed and distance for your glider, and suggested tasks |
| XC, next week | meteoblue, Airmass, SkySight, Windy | meteoblue: 14-day point forecast. Airmass Pro: soaring maps up to 16 days. SkySight: soaring maps to 5 days. Windy: free maps to 5 days. AV Layers: GFS points to 7 days |
| Hike and fly, no signal | AV Layers | Points, routes and map areas, free. Airmass keeps one task; SkySight Inflight (Android, paid) works offline |
| Sailplane task, flight computer | SkySight, Airmass, TopMeteo | Forecasts for sailplanes, with LXNAV and SeeYou links |
| Ridge or wave | SkySight, Airmass; AV Layers | SkySight and Airmass Pro: ridge and wave maps. AV Layers: an experimental ridge map, and a wave section along a route where a [1–3 km model](#models-and-horizon) other than HRDPS runs, free |
| Travelling | AV Layers, Windy, Soaringmeteo | AV Layers: GFS 28 km from 55°S to 65°N, except China, Russia, Greenland and [most of Africa](../reference.md#gfs-gfs-soaring). Windy: ECMWF 9 km worldwide. Soaringmeteo: six world regions at 25 km |
| Reading the sky yourself | Windy, meteoblue | Windy: radiosondes beside model soundings. meteoblue: about 24 models side by side |
| Asking an AI assistant | AV Layers, SkySight | AV Layers: [forecast tools](../../apps/mcp/README.md) for any MCP client, free. SkySight: [Claude, ChatGPT and other MCP clients](https://skysight.io/api/assistants), with a subscription or trial |

## What AV Layers does

| Stars | Launch card | Route | Go or no-go (v2) |
|---|---|---|---|
| ![AV Layers star map around Governador Valadares](img/av-gv-stars.webp) | ![AV Layers launch card, Governador Valadares, 15:00](img/av-gv-phone.webp) | ![AV Layers route profile from Governador Valadares, 81.3 km, from 12:00](img/av-gv-route.webp) | ![AV Layers v2, the same launch at 15:00, marked no-go for wind direction](img/av-gv-v2.webp) |

Governador Valadares, Brazil, Tue 29 Dec, GFS 28 km. At 15:00 the launch rates
4★ while the wind misses its sectors: the card's dial turns red, and v2, which
reads the wind at launch height, calls it a no-go.

- **Stars.** Daylight hours rated up to 5★ for paraglider thermal soaring, with
  hazards marked, on the map and the Clock ([how](../science.md#star-rating)).
- **Launch fit.** ParaglidingEarth and OpenStreetMap launches with their wind
  sectors drawn round the forecast wind.
- **Any point.** Windgram, Sounding, Meteogram and Models.
- **XC.** [Reach](../science.md#xc-reach) by day or hour, open or triangle, for
  three paraglider classes and hang gliders, plus suggested XContest tasks (FAI,
  flat, out-and-return and open) with FAI sectors.
- **Routes.** The forecast at arrival along up to 30 turnpoints, or a wave
  section at one hour. Export `.xctsk`, `.cup`, `.gpx`, `.kml` or an XCTrack QR.
- **Terrain.** 3D view, glide reach, [ridge lift](../science.md#ridge-lift).
- **Offline.** Points, routes and map areas
  ([what needs a connection](../../README.md#before-losing-signal)).
- **Also on the map.** Convergence and visibility (both experimental), cloud
  base and cover, CAPE, storms, isobars, airspace.

[v2](https://www.windmark.app/v2/), the redesign, adds your own wind and gust
limits, a ranked launch list, saved routes with a verdict, up to five
forecast runs side by side, and a pickup page for your driver. Offline
downloads are in v1.

### Models and horizon

| Region | Model | Hourly maps |
|---|---|---|
| 55°S–65°N | GFS 28 km | 72 h; points to 7 days |
| Alps | ICON-CH1 1 km, ICON-CH2 2 km | 33 h, 72 h; ICON-CH2 points to 5 days |
| Europe | ICON-EU 7 km | 72 h |
| Contiguous United States | RRFS 3 km | 84 h |
| Canada | HRDPS 2.5 km | 48 h |
| New Zealand | WRF 1.5 km (central Southern Alps), ICON 13 km | 72 h |
| Northern Virginia, Caucasus | WRF 1 km, WRF 3 km | 72 h |

Hours count from the model run. GFS and ICON-CH2 points continue
3-hourly after 72 h.
[Exact areas](../reference.md#configured-models).

## Feature by feature

● yes · ◐ partly or experimental · $ paid plan, some with [free hours](#cost) · – not found · ? not verified. Prices: [cost](#cost).

**Forecast**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Climb rate map | ● | – | ● $ | ● $ | ● $ | ● | ● |
| Thermal top map | ● | ● | ● $ | ● $ | ● $ | ● | ● |
| Cloud base map | ● | ● | ● $ | ● $ | ● $ | ● | ◐ |
| XC potential map | ● stars, ◐ reach | – | ● $ distance | ● $ distance, speed | ● $ 3 colours | ● $ speed, distance | – |
| Convergence | ◐ experimental | – | ● $ | ● $ | – | ● $ | ◐ |
| Ridge lift | ◐ experimental | – | – | ● $ | – | ● $ | – |
| Wave | ◐ route section | – | – | ● $ | – | ◐ $ beta | – |
| Storms | ● | ● | ● | ● $ | ● $ | ● | – |
| Time-height chart | ● | ● | ● | ● $ | ● $ | ● | ● |
| Sounding | ● | ● | ● $ | ● $ | ● $ | ● | ● |
| Radiosondes | – | ● | ? | ? | ● $ | ? | – |
| Models at a point | ● | ● | ● | ◐ $ | ● $ | ● | ● |

**Planning and use**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Launch sites | ● wind fit | ● | – | ● $ suitability | – | ● wind fit | ● |
| Route forecast | ● | ◐ $ | – | ● $ | ● $ | ● $ | ◐ scoring |
| XCTrack export | ● | – | – | ? | – | ● | ● |
| Live stations | – | ● | ◐ airports | ? | – | ◐ airports | – |
| Forecast alerts | – | ● | ◐ meteoMail | ● $ | – | – | – |
| Airspace | ● | ● plugin | – | ● $ | – | ● | ● |
| Offline | ● | – | ◐ app | ◐ $ Android | – | ◐ one task | – |
| Store app | – | ● | ● | ◐ Android | – | – | ◐ Android; iOS from 2019 |

## Cost

| | Free | Paid | Account |
|---|---|---|---|
| AV Layers | Everything | – | None |
| Windy | Thermals, cloud base, CAPE, sounding, Airgram; 3-hourly, 5 days | Premium, US$2.99, US$24.99 or US$29.99 in the US App Store: hourly, 15 days, route planner | Premium |
| meteoblue | 14-day forecast, MultiModel, AIR meteogram; ads | point+, €10 for 1 month to €50 for 12, optional renewal: soaring maps, thermal diagram, sounding; 14-day trial | point+ |
| SkySight | 7-day trial | US$89/yr | Yes |
| XC Skies | The next hours, no account; 30-day trial | US$39.95/yr, US$29.95 for 6 months, US$4.95/month | Trial and subscription |
| Airmass | Today on ICON, no account; 24–48 h on every model with one | Pro, US$35.99/yr or US$3.99/month: up to 16 days, ridge, wave, convergence, XC speed, full routes; 7-day trial (card needed) | Free account for models |
| Meteo-Parapente | Most days; two a week kept for members | €36/yr, no automatic renewal | Members |
| Fickle Sports | Everything | – | Your wing, limits, own sites and alerts |
| GlideOrNot | Everything | – | Saved limits and alerts |

Windy has held a majority of meteoblue since June 2024; the two sell separate
plans.

## Where AV Layers falls short

- **Europe outside the Alps** has ICON-EU 7 km. Others run 1–2.5 km.
- **No ECMWF**, and no sailplane polars.
- **Maps end** 33 to 84 h after the model run.
- **Ridge** still needs [flight-track calibration](https://github.com/avlayers/av-layers/issues/1149).
- **No live stations** or radiosondes.
- **No alerts** or drive times.
- **Web app only**, in English.

## Others

| | Region | Cost | Notes |
|---|---|---|---|
| [Burnair](https://www.burnair.ch/portfolio-item/burnair-map/) | Switzerland; forecasts across much of Europe | Free tier; CHF 59–129/yr | 5,000+ launches and landings, valley winds, live wind, webcams; iOS and Android |
| [Soaringmeteo](https://soaringmeteo.org/) | Six world regions at 25 km; Alps 2–6 km | Free, open source | GFS for about a week, WRF for 4 days |
| [RASP UK](https://rasp.stratus.org.uk/) | UK | Free | 2 km today and tomorrow, 12 km to 6 days; a star rating for foot launch |
| [TopMeteo](https://www.topmeteo.eu/en/) | Europe, Morocco, US, southern Africa | €67.90–139.90/yr; 7-day trial | Glider, hang glider and paraglider distance maps; SeeYou and LXNAV from €79.90 |
| [DHV weather](https://www.dhv.de/wetter/dhv-wetter/) | Germany and the Alps | Free | Forecast written for free flight, in German |
| [Paraglidable](https://paraglidable.com/) | World | Free | Odds of flying and of XC for 10 days |

## Sources

Each head-to-head lists its sources. The others: their linked pages.
