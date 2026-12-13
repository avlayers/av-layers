// A lazy chunk for first visits only: no imports, so it splits no shared module out of the startup chunks.

/**
 * A flying area inside each common browser zone, `zone lat lon` per row. A zone missing here takes the first row
 * with its area prefix and its offset now (Europe/Amsterdam takes Zurich); else the world view stays.
 */
const AREAS = `Europe/Zurich 46.69 7.86|Europe/Paris 45.9 6.13|Europe/Berlin 47.55 10.4|Europe/Vienna 46.75 13.18|Europe/Rome 45.79 11.73
|Europe/Ljubljana 46.25 13.58|Europe/Madrid 42 .76|Europe/London 53.35 -1.81|Europe/Dublin 53.05 -6.35|Europe/Lisbon 40.32 -7.61
|Europe/Bucharest 45.45 25.55|Europe/Sofia 42.65 24.75|Europe/Athens 39.3 22.9|Europe/Istanbul 36.55 29.13|Asia/Yerevan 40.3 44.6
|Asia/Tbilisi 42.47 44.47|Asia/Kolkata 32.05 76.7|Asia/Calcutta 32.05 76.7|Asia/Kathmandu 28.25 83.95|Asia/Katmandu 28.25 83.95
|Asia/Almaty 43.1 77|Asia/Tokyo 35.4 138.6|America/New_York 41.7 -74.4|America/Chicago 35.2 -85.5|America/Denver 39.75 -105.25
|America/Phoenix 34.8 -111.8|America/Los_Angeles 34.3 -118|America/Vancouver 50.3 -122.8|America/Edmonton 51.3 -117
|America/Mexico_City 19.2 -100.13|America/Bogota 4.41 -76.15|America/Lima -12.12 -77.05|America/Sao_Paulo -18.85 -41.95
|America/Argentina/Buenos_Aires -30.97 -64.5|America/Santiago -33.4 -70.5|Africa/Johannesburg -25.75 27.85
|Australia/Sydney -32.5 150.8|Australia/Melbourne -36.73 146.96|Australia/Brisbane -27.93 153|Australia/Adelaide -34.9 138.7
|Australia/Perth -32 116.1|Australia/Hobart -42 147|Pacific/Auckland -44.7 169.1|Pacific/Honolulu 21.33 -157.7`;

/** A flying area and the IANA zone its clock reads. */
export interface FirstVisitArea { readonly zone: string; readonly lat: number; readonly lon: number }

const areas = (): FirstVisitArea[] => AREAS.split('|').map(row => {
  const [zone, lat, lon] = row.trim().split(' ');
  return { zone: zone!, lat: Number(lat), lon: Number(lon) };
});

/** The flying area a visitor in `zone` opens on: the zone's own row, else a row on the same continent and offset now. */
export function firstVisitArea(zone: string, nowMs: number): FirstVisitArea | null {
  const rows = areas(), own = rows.find(row => row.zone === zone);
  if (own) return own;
  const prefix = zone.split('/')[0] + '/', clock = (timeZone: string) => { try { return new Date(nowMs).toLocaleString('en-GB', { timeZone }); } catch { return null; } };
  const here = clock(zone);
  return here === null ? null : rows.find(row => row.zone.startsWith(prefix) && clock(row.zone) === here) ?? null;
}
