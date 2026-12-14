import { renderSVG } from 'uqr';
import { encodeIntegers, type Turnpoint } from './route-model';

/** A turnpoint ready to export: its name and ground height (m MSL, null unknown). */
export interface Waypoint {
  readonly name: string;
  readonly lat: number;
  readonly lon: number;
  readonly altM: number | null;
}

export type RouteFormat = 'xctsk' | 'cup' | 'gpx' | 'kml';

/** Cylinder radius of every turnpoint, as XC planning tools use it. */
const RADIUS_M = 400;

interface WaypointOptions {
  /** Catalog launch elevations (m MSL) used per turnpoint when DEM ground height is absent. */
  readonly fallbackAltM?: readonly (number | null | undefined)[];
  /** Fall back to 0 m when neither DEM nor catalog elevation is available (offline task export). */
  readonly zeroFallback?: boolean;
}

interface RouteExportOptions {
  /** Route departure time (ISO string or epoch ms) emitted as XCTrack `sss.timeGates`. */
  readonly routeAt?: string | number | null;
}

/** Each turnpoint named after its launch (12 characters, unique ignoring case) or an unused `TP01`…, with its ground height rounded. @internal */
export function waypoints(points: readonly Turnpoint[], groundM: readonly number[], options?: WaypointOptions): Waypoint[] {
  const used = new Set<string>();
  const isClosedLoop = points.length > 2 && points[0]!.lat === points.at(-1)!.lat && points[0]!.lon === points.at(-1)!.lon;
  // Launch names claim theirs first, so a fallback never repeats one.
  // In a closed loop, the closing turnpoint shares the start launch's name rather than getting a TP fallback.
  const named = points.map((point, i) => {
    if (isClosedLoop && i === points.length - 1) return '';
    const name = point.name ? point.name.replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, 12).trim() : '';
    if (!name || used.has(name.toLowerCase())) return '';
    used.add(name.toLowerCase());
    return name;
  });
  const out: Waypoint[] = [];
  for (let i = 0; i < points.length; i++) {
    const point = points[i]!;
    let name = isClosedLoop && i === points.length - 1 ? out[0]!.name : named[i]!;
    for (let n = i + 1; !name; n++) {
      const fallback = `TP${String(n).padStart(2, '0')}`;
      if (!used.has(fallback.toLowerCase())) { name = fallback; used.add(fallback.toLowerCase()); }
    }
    const alt = groundM[i], catalog = options?.fallbackAltM?.[i];
    const altM = alt !== undefined && Number.isFinite(alt) ? Math.round(alt)
      : catalog !== undefined && catalog !== null && Number.isFinite(catalog) ? Math.round(catalog)
      : options?.zeroFallback ? 0 : null;
    out.push({ name, lat: point.lat, lon: point.lon, altM });
  }
  return out;
}

/** The XCTrack task a QR code carries (task format 2); null without every turnpoint's height, which it needs. */
export function xctrackQrText(points: readonly Waypoint[]): string | null {
  if (!points.every(p => p.altM !== null)) return null;
  const t = points.map(p => ({ n: p.name, z: encodeIntegers([p.lon * 1e5, p.lat * 1e5, p.altM!, RADIUS_M]) }));
  return `XCTSK:${JSON.stringify({ taskType: 'CLASSIC', version: 2, t })}`;
}

/** A QR code of `text` (the page's link, or the XCTrack task), or null where it holds too much. */
export function qrSvg(text: string): string | null {
  try { return renderSVG(text, { border: 2 }); } catch { return null; }
}

/** XCTrack's planner link, which opens the route in the app on a phone. */
export function xctrackLink(points: readonly Waypoint[]): string {
  const params = new URLSearchParams({ route: points.map(p => `${p.lat.toFixed(5)},${p.lon.toFixed(5)}`).join(':') });
  return `https://xctrack.org/xcplanner?${params}`;
}

/** Turnpoint role in an XCTrack CLASSIC task: TAKEOFF -> SSS -> ... -> ESS (or SSS -> ESS for 2 points). */
function xctskTurnpointType(index: number, count: number): 'TAKEOFF' | 'SSS' | 'ESS' | undefined {
  if (count < 2) return undefined;
  if (index === count - 1) return 'ESS';
  if (count === 2) return index === 0 ? 'SSS' : undefined;
  if (index === 0) return 'TAKEOFF';
  if (index === 1) return 'SSS';
  return undefined;
}

/** UTC `HH:MM:SSZ` gate string from `routeAt`, or null when absent/invalid. */
function xctskTimeGate(routeAt: string | number | null | undefined): string | null {
  if (routeAt == null) return null;
  const ms = typeof routeAt === 'number' ? routeAt : Date.parse(routeAt);
  if (!Number.isFinite(ms)) return null;
  return `${new Date(ms).toISOString().slice(11, 19)}Z`;
}

/** The route as a file in `format`; an unknown height is left out. */
export function routeFile(format: RouteFormat, points: readonly Waypoint[], options?: RouteExportOptions): { name: string; type: string; text: string } {
  switch (format) {
    case 'xctsk': {
      const gate = xctskTimeGate(options?.routeAt);
      return {
        name: 'route.xctsk', type: 'application/xctsk',
        text: JSON.stringify({
          taskType: 'CLASSIC', version: 1,
          turnpoints: points.map((p, i) => {
            const type = xctskTurnpointType(i, points.length);
            return {
              radius: RADIUS_M,
              waypoint: { name: p.name, lat: round6(p.lat), lon: round6(p.lon), ...p.altM === null ? {} : { altSmoothed: p.altM } },
              ...(type ? { type } : {})
            };
          }),
          ...(gate ? { sss: { type: 'RACE', direction: 'EXIT', timeGates: [gate] } } : {})
        })
      };
    }
    case 'cup': return { name: 'route.cup', type: 'application/x-cup', text: cup(points) };
    case 'gpx': return { name: 'route.gpx', type: 'application/gpx+xml', text: gpx(points) };
    case 'kml': return { name: 'route.kml', type: 'application/vnd.google-earth.kml+xml', text: kml(points) };
  }
}

/** Saves `file` through the browser's download. */
export function download(file: { name: string; type: string; text: string }): void {
  const url = URL.createObjectURL(new Blob([file.text], { type: file.type }));
  const link = Object.assign(document.createElement('a'), { href: url, download: file.name });
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

const round6 = (value: number) => Math.round(value * 1e6) / 1e6;
const xml = (text: string) => text.replace(/[<>&'"]/g, c => `&#${c.charCodeAt(0)};`);

/** SeeYou waypoints (`DDMM.mmmN`) and a task over them; `???` leaves takeoff and landing unset. */
function cup(points: readonly Waypoint[]): string {
  const angle = (value: number, width: number, hemispheres: string) => {
    // Whole thousandths of a minute first, so 59.9996' carries into the degree and never prints as 60.000.
    const thousandths = Math.round(Math.abs(value) * 60_000), degrees = Math.floor(thousandths / 60_000), minutes = (thousandths % 60_000) / 1000;
    return `${String(degrees).padStart(width, '0')}${minutes.toFixed(3).padStart(6, '0')}${value < 0 ? hemispheres[1] : hemispheres[0]}`;
  };
  const name = (p: Waypoint) => `"${p.name.replace(/"/g, '')}"`;
  const rows = points.map(p => `${name(p)},${name(p)},,${angle(p.lat, 2, 'NS')},${angle(p.lon, 3, 'EW')},${p.altM === null ? '' : `${p.altM}m`},1,,,,""`);
  return `name,code,country,lat,lon,elev,style,rwdir,rwlen,freq,desc\r\n${rows.join('\r\n')}\r\n-----Related Tasks-----\r\n"Route","???",${points.map(name).join(',')},"???"\r\n`;
}

function gpx(points: readonly Waypoint[]): string {
  const point = (tag: string, p: Waypoint) => `<${tag} lat="${p.lat.toFixed(6)}" lon="${p.lon.toFixed(6)}">${p.altM === null ? '' : `<ele>${p.altM}</ele>`}<name>${xml(p.name)}</name></${tag}>`;
  return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="AV Layers" xmlns="http://www.topografix.com/GPX/1/1">\n${points.map(p => point('wpt', p)).join('\n')}\n<rte><name>Route</name>\n${points.map(p => point('rtept', p)).join('\n')}\n</rte>\n</gpx>\n`;
}

function kml(points: readonly Waypoint[]): string {
  const coordinates = points.map(p => `${p.lon.toFixed(6)},${p.lat.toFixed(6)}${p.altM === null ? '' : `,${p.altM}`}`);
  const marks = points.map((p, i) => `<Placemark><name>${xml(p.name)}</name><Point><coordinates>${coordinates[i]}</coordinates></Point></Placemark>`).join('\n');
  return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n<Placemark><name>Route</name><LineString><tessellate>1</tessellate><coordinates>${coordinates.join(' ')}</coordinates></LineString></Placemark>\n<Folder><name>Turnpoints</name>\n${marks}\n</Folder></Document></kml>\n`;
}
