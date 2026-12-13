# AV Layers and other soaring forecasts

AV Layers is a free soaring forecast map for paraglider, hang glider and
sailplane pilots: no account, no ads, open source. This page sets it beside
Windy, meteoblue, SkySight, XC Skies, Airmass, Meteo-Parapente and four
regional tools, so you can pick the one that fits how and where you fly.
Facts checked 2026-12-13. [Report a wrong fact](https://github.com/avlayers/av-layers/issues/new).

Head to head, with screenshots: [Windy](windy.md) · [meteoblue](meteoblue.md) ·
[SkySight, XC Skies, Airmass and Meteo-Parapente](soaring-apps.md).

| AV Layers · WRF-NZ Alps 1.5 km | Windy · ECMWF 9 km, free tier |
|---|---|
| ![AV Layers dry thermal top over Wanaka and Queenstown, 16:00 Mon 14 Dec](img/av-nz-dry-top.webp) | ![Windy Thermals over Wanaka and Queenstown, 16:00 Mon 14 Dec](img/windy-nz-thermals.webp) |

Thermal tops over Wanaka and Queenstown, 16:00 NZDT. Windy: source windy.com.
AV Layers basemap © OpenStreetMap contributors, OpenFreeMap.

## Which one for you

| Pilot | Best fit | Why |
|---|---|---|
| New pilot, go or no-go | AV Layers | Stars for every hour, your launch's good wind sectors against the forecast wind, one card |
| Local PG/HG, North America | AV Layers; XC Skies | AV Layers: RRFS 3 km, HRDPS 2.5 km, free. XC Skies: hourly HRRR and radiosondes |
| Local PG/HG, Alps and Europe | Meteo-Parapente, Burnair, Soaringmeteo | 1–2.5 km Alpine models. AV Layers runs ICON-EU 7 km here; use it for stars, routes and offline |
| XC, next 3 days | AV Layers; Airmass, SkySight | AV Layers: star map, route profile with arrival times. Airmass Pro and SkySight: XC speed for your glider |
| XC, next week | Windy, meteoblue | Windy free maps to 6 days; meteoblue point forecast to 14. AV Layers: GFS point outlook to 7 days |
| Hike & fly, no signal | AV Layers | Saved points and routes work offline, free. Airmass keeps one day with a free account |
| Sailplane task, flight computer | SkySight, Airmass, TopMeteo | LXNAV and SeeYou overlays, task exports, wave |
| Ridge, coast or wave | SkySight, Airmass | 100 m ridge model (SkySight), ridge and lee-wave layers (Airmass Pro). AV Layers has neither |
| Travelling | AV Layers, Soaringmeteo | Both free. AV Layers: 55°S–65°N, leaving out Russia, China and most of Africa ([coverage](../data.md)). Soaringmeteo: worldwide at 25 km |
| Reading the sky yourself | Windy, meteoblue, XC Skies | Radiosondes beside model soundings (Windy, XC Skies), about 24 models side by side (meteoblue) |
| Paying nothing | AV Layers, Soaringmeteo, RASP sites, Windy | Free soaring layers; Windy's free tier steps 3-hourly |

## What AV Layers does

![AV Layers on a phone: Governador Valadares launch card at 15:00](img/av-gv-phone.webp)

- **Stars.** Every daylight hour rated ½–5★ for thermal soaring, on the map and
  in the timeline ([how](../science.md#star-rating)).
- **Launch fit.** ParaglidingEarth and OpenStreetMap launches with their good
  wind sectors drawn round the forecast wind, hour by hour.
- **Any point.** Windgram, Sounding, Meteogram, and Models side by side.
- **Routes.** Ground, ceiling, cloud base and leg wind along the line; arrival
  times from the wind triangle; XCTrack QR, `.xctsk`, `.cup`, `.gpx`, `.kml`.
- **Offline.** Saved points and routes, with no signal. On iPhone, add the
  app to the Home Screen first.
- **More layers.** Climb, convergence, cloud base, CAPE with storm marks, airspace.

Models: GFS 28 km for 55°S–65°N, ICON-EU 7 km for Europe, RRFS 3 km for the
US, HRDPS 2.5 km for Canada, ICON 13 km for New Zealand, and WRF at 1.5 km
(central Southern Alps), 1 km (northern Virginia) and 3 km (Caucasus)
([all models](../reference.md#configured-models)). Maps run up to 3½ days;
GFS points run 7.

## Feature by feature

● yes · ◐ partly · – not found · ? not verified. Free or paid: see [cost](#cost).

**Forecast**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Climb rate map | ● | – | ● | ● | ● | ● | ● |
| Thermal top map | ● | ● | ● | ● | ● | ● | ● |
| Cloud base map | ● | ● | ● | ● | ● | ● | ? |
| XC rating map | ● stars | – | ● distance | ● distance, speed | ◐ 3 colours | ● speed, distance | – |
| Convergence | ● | – | ● | ● | – | ● | ? |
| Ridge lift | – | – | – | ● | – | ● | – |
| Wave | – | – | – | ● | – | ● | – |
| Storms | ● | ● | ● | ● | ● | ● | ? |
| Time-height chart | ● | ● | ● | ● | ● | ● | ● |
| Sounding | ● | ● | ● | ● | ● | ● | ● |
| Radiosondes | – | ● | ? | ? | ● | ? | ? |
| Models at a point | ● | ● | ● | ◐ | ● | ● | ● |

**Planning and use**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Launches with wind fit | ● | ◐ | – | ● | – | ◐ | ◐ |
| Route forecast | ● | ◐ VFR | ◐ section | ● | ● | ● | ◐ scoring |
| XCTrack export | ● | – | – | ? | – | ● | ● |
| Airspace | ● | ◐ web | – | ● | – | ● | ● |
| Offline | ● | – | ◐ app | ◐ | – | ● | ? |
| Store app | – | ● | ● | – | – | – | ● |
| Languages | 1 | many | many | ? | ? | 13 | ? |

## Cost

| | Free | Paid | Account |
|---|---|---|---|
| AV Layers | Everything | – | None |
| Windy | Thermals, cloud base, CAPE, sounding, Airgram; 3-hourly, about 6 days | Premium, US$24.99 or US$29.99 plans (US App Store): hourly, 15 days, sharper maps, route planner | Premium |
| meteoblue | 14-day forecast, MultiModel, 3-day AIR meteogram; soaring maps for the current hour; ads | point+ €50/yr or €10/month: soaring maps, thermal meteogram, sounding | point+ |
| SkySight | 7-day trial | US$89/yr (US price) | Yes |
| XC Skies | Map without an account; 30-day trial | US$39.95/yr | Trial and subscription |
| Airmass | Today, ICON, no account; every model about 24 h ahead with a free account | Pro: more days, ridge, wave, convergence, XC speed; price at checkout | Free account for models |
| Meteo-Parapente | Most days; some days for members | €36/yr | Members |

Windy has held a majority of meteoblue since June 2024; the two sell separate plans.

## Where AV Layers falls short

- **Europe** tops out at ICON-EU 7 km. Alpine tools run 1–2.5 km.
- **No ECMWF**, no ridge lift, no wave forecast, no glider polar.
- **Maps run up to 3½ days**; days 4–7 are GFS point outlooks.
- **No verification** against flights or stations published yet.
- **No radiosondes** or live stations.
- **Web app only**, English only.

## Others

| | Region | Cost | Notes |
|---|---|---|---|
| [Burnair](https://www.burnair.ch/) | Switzerland, Alps | Free tier; CHF 59–129/yr | 5,000+ launches, valley winds, airspace with activation times |
| [Soaringmeteo](https://soaringmeteo.org/) | World 25 km; Alps 2 km | Free, open source | WRF over the Alps, GFS worldwide |
| RASP sites, e.g. [RASP UK](https://rasp.stratus.org.uk/) | Regional | Free | Club-run WRF; coverage depends on volunteers |
| [TopMeteo](https://www.topmeteo.eu/en/) | Europe, Africa, US | €67.90–139.90/yr | Glider-focused; SeeYou and LXNAV |

## Sources

Each head-to-head lists its sources. Burnair, Soaringmeteo, RASP and TopMeteo:
their linked home pages, checked 2026-12-13. AV Layers screenshots: basemap
© OpenStreetMap contributors, OpenFreeMap.
