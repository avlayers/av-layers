# AV Layers and other soaring forecasts

AV Layers is a free, open-source forecast map for paraglider and hang glider
pilots. It has no ads or accounts.

The paired screenshots preserve the forecasts and older controls from each
comparison. See [For pilots](../../README.md#for-pilots) for today's controls.
Fickle Sports and GlideOrNot were checked on 2026-12-19 and the other
services on 2026-12-13. [Report a wrong fact](https://github.com/avlayers/av-layers/issues/new).

Head to head · [Windy](windy.md) · [meteoblue](meteoblue.md) ·
[SkySight, XC Skies, Airmass and Meteo-Parapente](soaring-apps.md) ·
[Fickle Sports and GlideOrNot](site-finders.md).

| AV Layers · WRF-NZ Alps 1.5 km | Windy · ECMWF 9 km, free tier |
|---|---|
| ![AV Layers dry thermal top over Wanaka and Queenstown, 16:00 Mon 14 Dec](img/av-nz-dry-top.webp) | ![Windy Thermals over Wanaka and Queenstown, 16:00 Mon 14 Dec](img/windy-nz-thermals.webp) |

Thermal tops over Wanaka and Queenstown, 16:00 NZDT. AV Layers' 1.5 km run
covers the central Southern Alps; most places get GFS 28 km, as in the
[Governador Valadares pairs](windy.md#same-place-same-hour). Windy: source
windy.com. AV Layers: basemap © OpenStreetMap contributors, OpenMapTiles,
OpenFreeMap.

## Which one for you

| Pilot | Best fit | Why |
|---|---|---|
| Club pilot, which day and hours at my launch | AV Layers; Burnair in Switzerland | Stars by the hour and your launch's good wind sectors against the forecast wind, on one card. Burnair: today's launch forecast, free |
| Which of my sites this week | Fickle Sports, GlideOrNot | Fickle Sports: every site within a drive ranked by day, with drive time, a 7-day score and ridge days. GlideOrNot: sites within 320 km that fit your own limits in the next 7 days, with email alerts (account). AV Layers shows launch wind fit and thermal stars by hour |
| Local PG/HG, North America | AV Layers; XC Skies | AV Layers: RRFS 3 km, HRDPS 2.5 km, free. XC Skies: HRRR updated every hour, radiosondes |
| Local PG/HG, Alps and Europe | Meteo-Parapente, Soaringmeteo, Burnair | Meteo-Parapente and Soaringmeteo: 1–2.5 km Alpine models. Burnair: 5,000+ launches, valley winds. AV Layers runs ICON-EU 7 km here; use it for stars, routes and offline |
| XC, next 3 days | AV Layers; Airmass, SkySight | AV Layers: star map, route profile with arrival times. Airmass Pro: XC speed from your polar. SkySight: XC speed and flight distance. In the Alps, Meteo-Parapente's XC planner |
| XC, next week | Windy, meteoblue | Windy free maps to 6 days; meteoblue point forecast to 14. AV Layers: GFS point outlook to 7 days |
| Hike & fly, no signal | AV Layers | Download point forecasts, routes and map areas for free. Airmass keeps one day with a free account |
| Sailplane task, flight computer | SkySight, Airmass, TopMeteo | Instrument overlays (SkySight, TopMeteo), task files for LXNAV, FLARM and XCSoar (Airmass), wave (SkySight, Airmass) |
| Ridge, coast or wave | AV Layers, SkySight, Airmass, Fickle Sports | AV Layers shows ridge lift and a Wave cross-section along a route. SkySight has a 100 m ridge model, Airmass Pro has ridge and lee-wave layers and Fickle Sports scores ridge days per site |
| Travelling | AV Layers, Soaringmeteo | Both free. AV Layers GFS covers land and coasts from 55°S to 65°N with [regional exclusions](../reference.md#gfs-gfs-soaring). Soaringmeteo: worldwide at 25 km |
| Reading the sky yourself | Windy, meteoblue, XC Skies | Radiosondes beside model soundings (Windy, XC Skies), about 24 models side by side (meteoblue) |
| Paying nothing | AV Layers, Soaringmeteo, RASP sites, Fickle Sports, GlideOrNot, Windy | Free soaring layers; Fickle Sports' free site scores; GlideOrNot's free site checks; Windy's free tier steps 3-hourly |

## What AV Layers does

| Stars | Launch card | Route |
|---|---|---|
| ![AV Layers star map around Governador Valadares, 15:00 Sun 13 Dec](img/av-gv-stars.webp) | ![AV Layers launch card, Governador Valadares, 15:00 Sun 13 Dec](img/av-gv-phone.webp) | ![AV Layers route profile from Governador Valadares, 82.6 km, from 12:00 Sun 13 Dec](img/av-gv-route.webp) |

Governador Valadares, Brazil, Sun 13 Dec, GFS 28 km.

- **Stars.** Daylight hours rated up to 5★ for paraglider thermal soaring,
  hazards marked, on the map and along the Clock ([how](../science.md#star-rating)).
- **Launch fit.** ParaglidingEarth and OpenStreetMap launches with their good
  wind sectors drawn round the forecast wind, hour by hour.
- **Any point.** Switch between Windgram, Sounding, Meteogram and Models.
- **Ridge.** [Net climb](../science.md#ridge-lift) 50 m above the slope.
- **Routes.** XC shows the forecast at arrival along the route. Wave shows
  a cross-section at one hour. Export XCTrack QR, `.xctsk`, `.cup`, `.gpx` or `.kml`.
- **Offline.** Download points, routes and map areas before losing signal.
  Packs omit Ridge tiles and Wave cross-sections. On iPhone, add the app to
  the Home Screen and download there.
- **More layers.** Climb, convergence, cloud base, CAPE with storm marks,
  airspace.
- **Units.** m, km/h and m/s, or ft, mph and ft/min.

Models: GFS 28 km for 55°S–65°N, ICON-EU 7 km for Europe, RRFS 3 km for the
US, HRDPS 2.5 km for Canada, ICON 13 km for New Zealand, and WRF at 1.5 km
(central Southern Alps), 1 km (northern Virginia) and 3 km (Caucasus)
([all models](../reference.md#configured-models)). From the model run, hourly maps reach
48 h on HRDPS, 84 h on RRFS and 72 h on the other models. GFS point forecasts
continue every three hours through day 7.

## Feature by feature

● yes · $ paid plan · ◐ partly · – not found · ? not verified. Prices: [cost](#cost).

**Forecast**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Climb rate map | ● | – | ● $ | ● $ | ● | ● | ● |
| Thermal top map | ● | ● | ● $ | ● $ | ● | ● | ● |
| Cloud base map | ● | ● | ● $ | ● $ | ● | ● | ? |
| XC rating map | ● stars | – | ● $ distance | ● $ distance, speed | ● 3 colours | ● $ speed, distance | – |
| Convergence | ● | – | ● $ | ● $ | – | ● $ | ? |
| Ridge lift | ● | – | – | ● $ | – | ● $ | – |
| Wave | ◐ route section | – | – | ● $ | – | ● $ | – |
| Storms | ● | ● | ● | ● $ | ● | ● | ? |
| Time-height chart | ● | ● | ● | ● $ | ● $ | ● | ● |
| Sounding | ● | ● | ● $ | ● $ | ● $ | ● | ● |
| Radiosondes | – | ● | ? | ? | ● $ | ? | ? |
| Models at a point | ● | ● | ● | ◐ $ | ● | ● | ● |

**Planning and use**

| | AV Layers | Windy | meteoblue | SkySight | XC Skies | Airmass | Meteo-Parapente |
|---|:-:|:-:|:-:|:-:|:-:|:-:|:-:|
| Launch sites | ● wind fit | ● | – | ● $ suitability | – | ● | ● |
| Route forecast | ● | ◐ $ VFR | ◐ $ section | ● $ | ● $ | ● | ◐ scoring |
| XCTrack export | ● | – | – | ? | – | ● | ● |
| Airspace | ● | ◐ web | – | ● $ | – | ● | ● |
| Offline | ● | – | ◐ app | ◐ $ | – | ● | ? |
| Store app | – | ● | ● | – | – | – | ◐ |

## Cost

| | Free | Paid | Account |
|---|---|---|---|
| AV Layers | Everything | – | None |
| Windy | Thermals, cloud base, CAPE, sounding, Airgram; 3-hourly, about 6 days | Premium (US App Store: US$2.99, US$24.99 or US$29.99 plans): hourly, 15 days, sharper maps, route planner | Premium |
| meteoblue | 14-day forecast, MultiModel, 3-day AIR meteogram; soaring maps for the current hour; ads | point+, €50 for 12 months or €10 for one, no renewal: soaring maps, thermal meteogram, sounding | point+ |
| SkySight | 7-day trial | US$89/yr (US price) | Yes |
| XC Skies | Map without an account; 30-day trial | US$39.95/yr | Trial and subscription |
| Airmass | Today, ICON, no account; every model about 24 h ahead with a free account | Pro: more days, ridge, wave, convergence, XC speed; 7-day trial | Free account for models |
| Meteo-Parapente | Most days; some days for members | €36/yr | Members |
| Fickle Sports | Everything | – | Free account, for your wing, limits and own sites |
| GlideOrNot | Everything | – | Optional, for saved limits and alerts |

Windy has held a majority of meteoblue since June 2024; the two sell separate
plans.

## Where AV Layers falls short

- **Europe** tops out at ICON-EU 7 km. Alpine tools run 1–2.5 km.
- **No ECMWF** or sailplane polar. Stars rate paraglider thermals.
- **Maps run 2–3½ days** from initialization. Only GFS points reach day 7.
- **Ridge** still needs [flight-track calibration](https://github.com/avlayers/av-layers/issues/1149).
- **No radiosondes** or live stations.
- **Web app only**, English only.

## Others

| | Region | Cost | Notes |
|---|---|---|---|
| [Burnair](https://www.burnair.ch/portfolio-item/burnair-map/) | Switzerland, Alps | Free tier; CHF 59–129/yr | 5,000+ launches, valley winds, airspace with activation times |
| [Soaringmeteo](https://soaringmeteo.org/) | World 25 km; Alps 2 km | Free, open source | WRF over the Alps, GFS worldwide |
| RASP sites, e.g. [RASP UK](https://rasp.stratus.org.uk/) | Regional | Free | Club-run WRF; coverage depends on volunteers |
| [TopMeteo](https://www.topmeteo.eu/en/) | Europe, Africa, US | €67.90–139.90/yr | Glider-focused; SeeYou and LXNAV |

## Sources

Each head-to-head lists its sources. Burnair, Soaringmeteo, RASP and TopMeteo:
their linked pages, checked 2026-12-13. AV Layers screenshots: basemap
© OpenStreetMap contributors, OpenMapTiles, OpenFreeMap; launches
ParaglidingEarth.
