# AV Layers and site finders: Fickle Sports, GlideOrNot

Two free web apps that start from flying sites: they check each site's
hourly forecast against wind limits and say which days and hours suit. AV Layers
maps soaring weather: climb, tops, stars, launch fit and routes. Checked
2026-12-28, with example forecasts from 2026-12-19; back to
[all tools](README.md).

[AV Layers v2](https://www.windmark.app/v2/) also ranks the launches in view
against your own wind and gust limits. The tables below describe v1.

## Fickle Sports

Ranks the paragliding sites near you for the week: each site and hour gets a
0–100 score for a chosen wing, with drive time and the best day.

**Choose AV Layers** for thermal strength and tops across the map,
convergence, cloud base and storms, a route profile with XCTrack export,
regional 1–3 km models, offline use, and no account.

**Choose Fickle Sports** for a ranked list of sites within a drive, a score
per site and hour that rates ridge soaring and sled rides as well as
thermals, ECMWF, UKV and AROME France, wind stations, webcams, rain radar,
alerts, and community site notes.

### Same place, same hour

Fickle Sports images: source ficklesports.com, signed out, used with
permission. AV Layers: basemap © OpenStreetMap contributors, OpenMapTiles,
OpenFreeMap; launches ParaglidingEarth.

**Ranked sites, Aparan (Armenia), week of Sat 19 Dec.** Fickle Sports lists
four sites within 100 km with drive time, flyable window, an hourly colour bar
from 08 to 17 and the best day. The site panel scores Tue 22 up to 83 for
ridge soaring: 18 km/h south at flying height, 5 at launch.

![Fickle Sports Explore list and Aparan site panel, Tue 22 Dec](img/fickle-am-explore.webp)

**Aparan, Sat 19 Dec, 14:00, on phones.** Both see a weak day. Fickle Sports
scores the 14:00 column 55, Marginal, a sled ride. AV Layers gives ½★ with a low-top
(TOL) mark and 7 G14 km/h at launch on WRF Caucasus 3 km.

| Fickle Sports · Open-Meteo Auto (Best Match) | AV Layers · WRF Caucasus 3 km |
|---|---|
| ![Fickle Sports hourly scores, Aparan, Sat 19 Dec](img/fickle-am-phone.webp) | ![AV Layers launch card, Aparan, 14:00 Sat 19 Dec](img/av-am-phone.webp) |

**Point detail.** Below the hourly table the Fickle Sports panel holds a wind
cross-section by altitude, emagram, model wind comparison, Stüve diagram,
twilight times and this thermal sky profile, where AV Layers has the
Windgram, Sounding, Meteogram and Models.

![Fickle Sports thermal sky profile, Aparan, Tue 22 Dec](img/fickle-am-sky.webp)

On 19 Dec 00:00 UTC Aparan's badge read "Updated 40 h ago" while its model
list showed model runs refreshed within the past hour.

**Portland West (UK coast), Sun 20 Dec, 12:00.** Both say no: Fickle Sports
scores 0 for gust spread (27 G48 km/h NW); AV Layers shows 28 G47 km/h in red
with lee and shear marks. Fickle Sports' one flyable day there that week is
Wed 23, 09:00–12:00 (78, ridge), past the end of AV Layers' 3-day ICON-EU map.

Open both: Aparan in
[AV Layers](https://www.windmark.app/?site=40.59130,44.47410&lat=40.5913&lon=44.4741&z=11)
and [Fickle Sports](https://ficklesports.com/map?range=week&site=APARAN&sk=pge%3A11564&panel=forecast&lat=40.5913&lng=44.4741&z=13.0);
Portland West in
[AV Layers](https://www.windmark.app/?site=50.55490,-2.44525&lat=50.5549&lon=-2.4453&z=11)
and [Fickle Sports](https://ficklesports.com/map?range=week&site=Portland+West&sk=pge%3A21468&panel=forecast&lat=50.5549&lng=-2.4453&z=11.0).

### Differences that matter

| | AV Layers | Fickle Sports |
|---|---|---|
| Opens on | Map of the soaring field at one hour | Map with a ranked site list: today, tomorrow, 3 days, week |
| Rating | Stars, ½–5, paraglider thermals | 0–100 per site and hour for a wing; thermal, ridge and sled days |
| Rating inputs | Climb, usable top, cloud, wind through the lift, rain, storms ([how](../science.md#star-rating)) | Wind and gust against the wing's range, direction against launch sectors, ridge-lift wind, climb net of the wing's sink, cloud base above launch, rain, visibility; checks for storms, overdevelopment, gust fronts, lee and rotor, foehn, sea-breeze fronts, wind gradient |
| Why a rating | Reason marks on the card | Factor-by-factor breakdown per hour |
| Drive and distance | – | Drive time and km per site, home base |
| Map | Climb, tops, stars, XC reach, Ridge, convergence, cloud base, CAPE, wind by height, satellite, 3D terrain | GFS 10 m wind, rain radar, wind stations, kk7 thermals and skyways, webcams, satellite, 3D terrain |
| Point charts | Windgram, Sounding, Meteogram, Models | Cross-section, emagram, Stüve, sky profile, model wind |
| Models | [Ten, 1–28 km](README.md#models-and-horizon) | Via Open-Meteo: Auto (Best Match, blended), UKV 2 km, AROME France, ICON-D2, ICON-EU, ARPEGE, GFS, ECMWF IFS |
| Horizon | [Maps 33–84 h, GFS points 7 days](README.md#models-and-horizon) | Scores 7 days, hourly or 3-hourly |
| Sites | ParaglidingEarth and OpenStreetMap launches; any point | ParaglidingEarth plus community sites with wind limits, hazards, parking, notes, photos and reviews |
| Route | Suggested tasks, forecast at arrival, XCTrack, `.cup`, `.gpx`, `.kml` | – |
| Airspace | Map, point and XC profile | openAIP on the map |
| Offline | [Downloaded points, routes and areas](README.md#what-av-layers-does) | App, map and site list; no forecasts found |
| Alerts | – | With an account |
| Account | None | Free; for your wing, limits, home base, own sites and logbook |
| Assistant | [Forecast tools for MCP clients](../../apps/mcp/README.md) | Goose, an AI chat that picks days and sites |
| Apps | Web app, Home Screen install | Web app |

Sources:

- Features, data and the score: [About](https://ficklesports.com/guides/about)
  (formerly Magic Skyweed; free), [terms](https://ficklesports.com/terms)
  (English law, updated 2026-12-24), the app signed out, 2026-12-18 and 19.
  Models, alerts and offline: the live map and its [service worker](https://ficklesports.com/sw.js),
  2026-12-28.
- Scores and inputs: the app's site forecasts for Aparan (ParaglidingEarth
  11564) and Portland West (21468), 2026-12-19.

## GlideOrNot

Map of 9,800+ hang gliding and paragliding launches, landings and schools from
OpenStreetMap, ParaglidingEarth, pilots' Google My Maps and pilot
submissions. Each site gets a 7-day hourly table of wind, gust, direction,
temperature, cloud and rain from Open-Meteo's blend, and badges for days that
fit limits you set. Run from Oregon.

**Choose AV Layers** for thermal strength, tops and stars on the map,
convergence, cloud base and storms, sounding and Windgram, routes, and 1–3 km
models.

**Choose GlideOrNot** for nearby sites that fit your limits, five sites side
by side for a day, a landing with each launch and its glide ratio, flying schools, NOAA station readings and forecasts at US
sites, pilot reports from the hill, ECMWF and ICON beside GFS, and email
alerts when a chosen site fits.

### Same place, same hour

**GlideOrNot's Whiskey Peak site, Wyoming, Sat 19 Dec, 14:00 MST.** Both say
no. GlideOrNot shows SW 54 G87 km/h at 10 m, failing the default wind, gust
and temperature limits. AV Layers shows 41 G71 km/h at 10 m on HRDPS
2.5 km in red, with a low-top (TOL) mark and no usable lift. GlideOrNot's
soaring table, captured for Fri 18, reads "Little" or "Weak" thermals topping
at 3,100 m, 300 m over the site.

Open both: [AV Layers](https://www.windmark.app/?lat=42.3105&lon=-107.5745&z=11)
and [GlideOrNot](https://glideornot.com/#site=gmm%3A1i-z_jSA%3A42.310524%2C-107.574482).

### Differences that matter

| | AV Layers | GlideOrNot |
|---|---|---|
| Opens on | Map of the soaring field at one hour | Site map; "Matches my conditions" badges the first fitting day |
| Rating | Stars, ½–5, paraglider thermals | Fits or fails your limits for your shortest window, 2 h by default |
| Rating inputs | Climb, usable top, cloud, wind through the lift, rain, storms | Wind (at launch height on launches), gust, direction, temperature, rain chance and rate, hours |
| Nearby search | Launches near the map centre, your location or a town | Up to 150 nearest sites within 40–320 km, by nearest, longest window or earliest |
| Thermals | Climb, top and cloud base maps; Windgram; Sounding | Table per site: thermal word, boundary-layer top, cloud base from dew point |
| Models | [Ten, 1–28 km](README.md#models-and-horizon) | Open-Meteo blend; GFS, ECMWF and ICON 10 m wind side by side; NOAA forecast in the US |
| Horizon | [Maps 33–84 h, GFS points 7 days](README.md#models-and-horizon) | 7 days, hourly |
| Live data | – | NOAA station readings (US), pilot reports kept 4 hours |
| Sites | ParaglidingEarth and OpenStreetMap launches; any point | OpenStreetMap, ParaglidingEarth, community Google My Maps, pilot submissions; schools |
| Route | Suggested tasks, forecast at arrival, XCTrack, `.cup`, `.gpx`, `.kml` | – |
| Airspace | Map, point and XC profile | – |
| Offline | [Downloaded points, routes and areas](README.md#what-av-layers-does) | Last-loaded forecasts |
| Alerts | – | Email when a chosen site fits or its window shrinks |
| Account | None | Optional; saves limits, favourites and alerts |
| Apps | Web app, Home Screen install | Web app, Home Screen install |

Sources:

- Features: [user guide](https://glideornot.com/learn/user-guide.html),
  [sources and thanks](https://glideornot.com/acknowledgements.html),
  [terms](https://glideornot.com/terms.html) (effective 2026-12-05, Oregon law).
- Forecasts: the app at Whiskey Peak, 2026-12-19.
