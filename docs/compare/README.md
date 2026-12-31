# AV Layers and other soaring forecasts

AV Layers is a free, open-source forecast map for paraglider and hang glider pilots, with no ads
or accounts. Checked 2026-12-28.
[Report a wrong fact](https://github.com/avlayers/av-layers/issues/new).

Head to head: [Windy](windy.md) · [meteoblue](meteoblue.md) ·
[SkySight, XC Skies, Airmass, Meteo-Parapente](soaring-apps.md) ·
[Fickle Sports, GlideOrNot](site-finders.md)

| AV Layers · WRF-NZ Alps 1.5 km | Windy · ECMWF 9 km, free tier |
|---|---|
| ![AV Layers dry thermal top over Wānaka and Queenstown, 16:00 Tue 29 Dec](img/av-nz-dry-top.webp) | ![Windy Thermals over Wānaka and Queenstown, 16:00 Tue 29 Dec](img/windy-nz-thermals.webp) |

Thermal tops over Wānaka and Queenstown, Tue 29 Dec, 16:00 NZDT. Where no regional model runs,
AV Layers uses [GFS 28 km](windy.md#same-place-same-hour). Windy: source windy.com. AV Layers:
basemap © OpenStreetMap contributors, OpenMapTiles, OpenFreeMap; terrain Mapterhorn; launches
ParaglidingEarth.

## Which one for you

| You want | Look at |
|---|---|
| Which hours at my launch | **AV Layers**: stars by the hour, and the wind against the launch's sectors. In Switzerland also **Burnair**: today's launch forecast, live wind and webcams, free |
| Which of my sites this week | **Fickle Sports**: sites within a drive, ranked by day. **GlideOrNot**: sites within 320 km that fit your limits, by email too. **AV Layers v2**: launches in view, against your limits |
| Local flying, North America | **AV Layers**: RRFS 3 km and HRDPS 2.5 km, free. **Airmass**: HRRR 3 km and HRDPS 2.5 km. **XC Skies**: HRRR and RRFS 3 km. **SkySight**: its own 1–2 km model (paid) |
| Local flying, Alps | **AV Layers**: ICON-CH1 1 km for 33 h, then ICON-CH2 2 km. **Meteo-Parapente**: both, ICON-D2 and AROME. **Airmass**: ICON-CH1, ICON-D2 and AROME. **XC Skies**: ICON-D2 and AROME. **Soaringmeteo**: WRF 2 km, free. **SkySight**: 1–2 km (paid). **Burnair**: valley winds (paid) |
| Local flying, rest of Europe | **Meteo-Parapente**, **SkySight**, **RASP UK**: 1–2.5 km models. **AV Layers** has ICON-EU 7 km here |
| XC, next 3 days | **AV Layers**: reach for four wings, suggested tasks, the forecast at arrival along a route. **SkySight**, **Airmass Pro**: speed and distance for your glider, suggested tasks |
| XC, next week | **meteoblue**: points to 14 days. **Airmass Pro**: maps to 16 days. **SkySight**, **Windy** (free): maps to 5 days. **AV Layers**: points to 7 days |
| Hike and fly, no signal | **AV Layers**: points, routes and areas, free. **Airmass**: one task. **SkySight Inflight**: Android, paid |
| Sailplane task, flight computer | **SkySight**, **Airmass**, **TopMeteo**: sailplane forecasts, with LXNAV and SeeYou links |
| Ridge or wave | **SkySight**, **Airmass Pro**: maps of both. **AV Layers**: an experimental ridge map, and a wave section along a route on a [1–3 km model](#models-and-horizon) other than HRDPS, free |
| Travelling | **AV Layers**: GFS 28 km from 55°S to 65°N, except China, Russia, Greenland and [most of Africa](../reference.md#gfs-gfs-soaring). **Windy**: ECMWF 9 km worldwide. **Soaringmeteo**: six regions at 25 km |
| Reading the sky yourself | **Windy**: radiosondes beside model soundings. **meteoblue**: about 24 models side by side |
| Asking an AI assistant | **AV Layers**: [tools](../../apps/mcp/README.md) for any MCP client, free. **SkySight**: [the same](https://skysight.io/api/assistants), with a subscription or trial |

## What AV Layers does

| Stars | Launch card | Route | Go or no-go (v2) |
|---|---|---|---|
| ![AV Layers star map around Governador Valadares](img/av-gv-stars.webp) | ![AV Layers launch card, Governador Valadares, 15:00](img/av-gv-phone.webp) | ![AV Layers route profile from Governador Valadares, 81.3 km, from 12:00](img/av-gv-route.webp) | ![AV Layers v2, the same launch at 15:00, marked no-go for wind direction](img/av-gv-v2.webp) |

Governador Valadares, Brazil, Tue 29 Dec, GFS 28 km. At 15:00 the launch rates 4★ while the wind
misses its sectors: the dial turns red, and v2, which reads the wind at launch height, calls it a
no-go.

- **Map:** climb, tops, [stars](../science.md#star-rating), cloud, CAPE, storms, wind by height,
  isobars, airspace. Experimental: convergence, [ridge lift](../science.md#ridge-lift), visibility
- **Any point:** Windgram, Sounding, Meteogram, and every model side by side
- **Launches:** those of ParaglidingEarth and OpenStreetMap, with the wind against their sectors
- **XC:** [reach](../science.md#xc-reach) by hour or day, open or triangle, for three classes of
  paraglider and hang gliders, and suggested XContest tasks with their FAI sectors
- **Routes:** the forecast at arrival along up to 30 turnpoints, or a wave section at one hour. To
  XCTrack, `.cup`, `.gpx` and `.kml`
- **Terrain:** 3D view and glide reach
- **Offline:** [points, routes and areas](../../README.md#before-losing-signal)
- **[v2](https://www.windmark.app/v2/):** your own wind and gust limits, a ranked list of launches,
  saved routes with a verdict, up to five runs side by side, a pickup page for your driver

### Models and horizon

| Region | Model | Hourly maps |
|---|---|---|
| 55°S–65°N | GFS 28 km | 72 h; 3-hourly maps to 165 h, points to 7 days |
| Alps | ICON-CH1 1 km, ICON-CH2 2 km | 33 h, 72 h; ICON-CH2 points to 5 days |
| Europe | ICON-EU 7 km | 72 h |
| Contiguous United States | RRFS 3 km | 84 h |
| Canada | HRDPS 2.5 km | 48 h |
| New Zealand | WRF 1.5 km (central Southern Alps), ICON 13 km | 72 h |
| Northern Virginia, Caucasus | WRF 1 km, WRF 3 km | 72 h |

Hours count from the model run. After 72 h the points come every 3 h.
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

Besides the gaps in the tables: 7 km in Europe outside the Alps, no ECMWF, no sailplane polars, no
drive times, English only. Ridge still needs
[flight-track calibration](https://github.com/avlayers/av-layers/issues/1149).

## Others

| | Region | Cost | Notes |
|---|---|---|---|
| [Burnair](https://www.burnair.ch/portfolio-item/burnair-map/) | Switzerland; forecasts across much of Europe | Free tier; CHF 59–129/yr | 5,000+ launches and landings, valley winds, live wind, webcams; iOS and Android |
| [Soaringmeteo](https://soaringmeteo.org/) | Six world regions at 25 km; Alps 2–6 km | Free, open source | GFS for about a week, WRF for 4 days |
| [RASP UK](https://rasp.stratus.org.uk/) | UK | Free | 2 km today and tomorrow, 12 km to 6 days; a star rating for foot launch |
| [TopMeteo](https://www.topmeteo.eu/en/) | Europe, Morocco, US, southern Africa | €67.90–139.90/yr; 7-day trial | Glider, hang glider and paraglider distance maps; SeeYou and LXNAV from €79.90 |
| [DHV weather](https://www.dhv.de/wetter/dhv-wetter/) | Germany and the Alps | Free | Forecast written for free flight, in German |
| [Paraglidable](https://paraglidable.com/) | World | Free | Odds of flying and of XC for 10 days |

Each head-to-head has its sources.
