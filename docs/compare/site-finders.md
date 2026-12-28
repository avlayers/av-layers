# AV Layers and site finders: Fickle Sports, GlideOrNot

Two free web apps that check the hourly forecast of each flying site against wind limits, and say which
days and hours suit. Checked 2026-12-28, with forecasts from 2026-12-19; [all tools](README.md).

**Choose AV Layers** over either for thermal strength and tops across the map, convergence, cloud base
and storms, routes with XCTrack export, regional 1–3 km models, and offline areas.
[v2](https://www.windmark.app/v2/) also ranks the launches in view against your own limits. The
examples below are from v1.

## Fickle Sports

Ranks the sites near you for the week. Each site and hour gets a score from 0 to 100 for a chosen wing.

**Choose Fickle Sports** for a ranked list within a drive, a score that also rates ridge soaring and sled
rides, ECMWF, UKV and AROME France, wind stations, webcams, rain radar, alerts, and site notes from the
community.

### Same place, same hour

**Ranked sites, Aparan (Armenia), week of Sat 19 Dec.** Four sites within 100 km, each with drive time,
flyable window, an hourly colour bar from 08 to 17 and the best day. The site panel scores Tue 22 up to
83 for ridge soaring: 18 km/h south at flying height, 5 at launch.

![Fickle Sports Explore list and Aparan site panel, Tue 22 Dec](img/fickle-am-explore.webp)

**Aparan, Sat 19 Dec, 14:00, on phones.** Both see a weak day. Fickle Sports scores 55, Marginal, a sled
ride. AV Layers gives ½★ with a low-top (TOL) mark and 7 G14 km/h at launch.

| Fickle Sports · Open-Meteo Auto (Best Match) | AV Layers · WRF Caucasus 3 km |
|---|---|
| ![Fickle Sports hourly scores, Aparan, Sat 19 Dec](img/fickle-am-phone.webp) | ![AV Layers launch card, Aparan, 14:00 Sat 19 Dec](img/av-am-phone.webp) |

**Portland West (UK coast), Sun 20 Dec, 12:00.** Both say no. Fickle Sports scores 0 for gust spread
(27 G48 km/h NW). AV Layers shows 28 G47 km/h in red with lee and shear marks. The one flyable day that
Fickle Sports has there that week, Wed 23 (78, ridge), is past the end of AV Layers' ICON-EU map.

**One point.** Fickle Sports has a wind cross-section by altitude, emagram, Stüve diagram, model
comparison, twilight times and this sky profile.

![Fickle Sports thermal sky profile, Aparan, Tue 22 Dec](img/fickle-am-sky.webp)

Fickle Sports: source ficklesports.com, signed out, used with permission. AV Layers: basemap ©
OpenStreetMap contributors, OpenMapTiles, OpenFreeMap; launches ParaglidingEarth.

Open both: Aparan in
[AV Layers](https://www.windmark.app/?site=40.59130,44.47410&lat=40.5913&lon=44.4741&z=11)
and [Fickle Sports](https://ficklesports.com/map?range=week&site=APARAN&sk=pge%3A11564&panel=forecast&lat=40.5913&lng=44.4741&z=13.0);
Portland West in
[AV Layers](https://www.windmark.app/?site=50.55490,-2.44525&lat=50.5549&lon=-2.4453&z=11)
and [Fickle Sports](https://ficklesports.com/map?range=week&site=Portland+West&sk=pge%3A21468&panel=forecast&lat=50.5549&lng=-2.4453&z=11.0).

### What Fickle Sports has

- **Score:** wind and gust against the range of the wing, direction against the launch, ridge-lift wind,
  climb net of the wing's sink, cloud base above launch, rain and visibility. It checks for storms,
  overdevelopment, gust fronts, lee and rotor, foehn, sea-breeze fronts and wind gradient, and shows
  every factor of an hour
- **Map:** GFS 10 m wind, rain radar, wind stations, kk7 thermals and skyways, webcams, satellite, 3D
  terrain, openAIP airspace
- **Models:** by Open-Meteo: a blend, UKV 2 km, AROME France, ICON-D2, ICON-EU, ARPEGE, GFS and ECMWF
  IFS, for 7 days
- **Sites:** ParaglidingEarth and the community's own, with limits, hazards, parking, photos and reviews
- **Account**, free: your wing, limits, home base, own sites, logbook and alerts
- **Goose:** a chat that picks days and sites
- **Offline:** the app, map and site list. No forecasts found

Sources: [About](https://ficklesports.com/guides/about) (formerly Magic Skyweed),
[terms](https://ficklesports.com/terms), the app signed out, 2026-12-18 and 19. Models, alerts and
offline: the live map and its [service worker](https://ficklesports.com/sw.js), 2026-12-28.

## GlideOrNot

A map of 9,800+ launches, landings and schools. Each site has a table of wind, gust, direction,
temperature, cloud and rain for 7 days, and badges on the days that fit your limits. Run from Oregon.

**Choose GlideOrNot** for nearby sites that fit your limits, five sites side by side for a day, a landing
with each launch and its glide ratio, flying schools, NOAA stations and forecasts at US sites, reports
from the hill, and an email when a chosen site fits.

### Same place, same hour

**Whiskey Peak, Wyoming, Sat 19 Dec, 14:00 MST.** Both say no. GlideOrNot shows SW 54 G87 km/h at 10 m,
which fails its default limits for wind, gust and temperature. AV Layers shows 41 G71 km/h at 10 m on
HRDPS 2.5 km in red, with a low-top (TOL) mark and no usable lift.

Open both: [AV Layers](https://www.windmark.app/?lat=42.3105&lon=-107.5745&z=11)
and [GlideOrNot](https://glideornot.com/#site=gmm%3A1i-z_jSA%3A42.310524%2C-107.574482).

### What GlideOrNot has

- **Verdict:** fits or fails your limits for wind (at launch height on launches), gust, direction,
  temperature, rain and hours, over your shortest window, 2 h by default
- **Search:** up to 150 sites within 40–320 km, by distance, longest window or earliest
- **Thermals:** a word, the top of the boundary layer, and a cloud base from the dew point
- **Models:** the blend of Open-Meteo, GFS, ECMWF and ICON wind side by side, NOAA in the US
- **Live:** NOAA stations in the US, and pilot reports for 4 hours
- **Sites:** OpenStreetMap, ParaglidingEarth, pilots' Google My Maps and submissions
- **Account**, optional: limits, favourites and alerts
- **Offline:** the forecasts loaded last

Sources: [user guide](https://glideornot.com/learn/user-guide.html),
[sources and thanks](https://glideornot.com/acknowledgements.html),
[terms](https://glideornot.com/terms.html); the app at Whiskey Peak, 2026-12-19.
