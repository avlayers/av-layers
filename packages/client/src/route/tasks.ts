/** Routes as files and codes for flight instruments. Unknown heights are left out, because 0 would be a valid height. */
import { lonNear } from '@av/contracts/longitude';
import { encodeSigned } from '@av/contracts/polyline';
import type { TaskFormat, Turnpoint } from './model.ts';

export interface Waypoint {
  readonly lat: number;
  readonly lon: number;
  readonly name: string;
  /** Ground height, m MSL. */
  readonly altM: number | null;
}
/** Radius of the turnpoints, m, the usual value of planning sites. */
const RADIUS = 400;
const NAME_LETTERS = 12;

/** Unique names of at most 12 letters; `TP01` for a point without one. The end of a closed route has the name of its start. */
export function waypoints<T extends Turnpoint & { readonly altM: number | null }>(
  input: readonly T[], fallbackName?: (point: Turnpoint) => string | undefined
): (Omit<T, 'name' | 'altM' | 'lon'> & Waypoint)[] {
  const points = input.map(point => ({ ...point, lon: lonNear(point.lon, 0) }));
  const used = new Set<string>();
  const last = points.length - 1;
  const closing = last >= 2 && points[0]!.lat === points[last]!.lat && points[0]!.lon === points[last]!.lon ? last : -1;
  const claim = (name: string) => {
    const key = name.toLowerCase();
    if (!name || used.has(key)) return '';
    used.add(key);
    return name;
  };
  // Reserve launch names first, including any that look like the fallback TP01.
  const names = points.map((point, i) => {
    if (i === closing) return '';
    const label = point.name || fallbackName?.(point);
    return label ? claim(label.replace(/[^\p{L}\p{N} .'-]/gu, '').trim().slice(0, NAME_LETTERS).trim()) : '';
  });
  return points.map((point, i) => {
    let name = i === closing ? names[0]! : names[i]!;
    for (let n = i + 1; !name; n++) name = claim(`TP${String(n).padStart(2, '0')}`);
    names[i] = name;
    return { ...point, name, altM: point.altM === null ? null : Math.round(point.altM) };
  });
}

/** Rounded integers as polyline letters without deltas, as XCTrack's QR turnpoints carry them. */
const integers = (values: readonly number[]): string => values.map(value => encodeSigned(Math.round(value))).join('');

/** The content of an XCTrack code (task format 2); null while a height is missing, because the format needs all of them. */
export function xctrackCode(points: readonly Waypoint[]): string | null {
  if (points.some(({ altM }) => altM === null)) return null;
  return `XCTSK:${JSON.stringify({ taskType: 'CLASSIC', version: 2, t: points.map(({ name, lat, lon, altM }) => ({ n: name, z: integers([lonNear(lon, 0) * 1e5, lat * 1e5, altM!, RADIUS]) })) })}`;
}
/** Opens the route in XCTrack on the device. */
export const xctrackLink = (points: readonly Turnpoint[]): string =>
  `https://xctrack.org/xcplanner?${new URLSearchParams({ route: points.map(({ lat, lon }) => `${lat.toFixed(5)},${lonNear(lon, 0).toFixed(5)}`).join(':') })}`;

const xml = (text: string): string => text.replace(/[<>&'"]/g, letter => `&#${letter.charCodeAt(0)};`);
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;
const MILLIMINUTES_PER_DEGREE = 60_000;
/** `DDMM.mmmN`. Rounded to thousandths of a minute first, so 59.9996' becomes the next degree instead of 60.000. */
function angle(value: number, width: number, sides: string): string {
  const parts = Math.round(Math.abs(value) * MILLIMINUTES_PER_DEGREE);
  const degrees = Math.floor(parts / MILLIMINUTES_PER_DEGREE);
  return `${String(degrees).padStart(width, '0')}${((parts % MILLIMINUTES_PER_DEGREE) / 1000).toFixed(3).padStart(6, '0')}${value < 0 ? sides[1] : sides[0]}`;
}
const FILES: Readonly<
  Record<TaskFormat, { readonly type: string; readonly text: (points: readonly Waypoint[]) => string }>
> = {
  xctsk: {
    type: 'application/xctsk',
    text: points =>
      JSON.stringify({
        taskType: 'CLASSIC',
        version: 1,
        turnpoints: points.map(({ name, lat, lon, altM }) => ({
          radius: RADIUS,
          waypoint: { name, lat: round6(lat), lon: round6(lon), ...(altM === null ? {} : { altSmoothed: altM }) }
        }))
      })
  },
  cup: {
    type: 'application/x-cup',
    text(points) {
      const label = ({ name }: Waypoint) => `"${name}"`;
      const once = points.length > 2 && points[0]!.name === points.at(-1)!.name ? points.slice(0, -1) : points;
      const rows = once.map(
        point =>
          `${label(point)},${label(point)},,${angle(point.lat, 2, 'NS')},${angle(point.lon, 3, 'EW')},${point.altM === null ? '' : `${point.altM}m`},1,,,,""`
      );
      return `name,code,country,lat,lon,elev,style,rwdir,rwlen,freq,desc\r\n${rows.join('\r\n')}\r\n-----Related Tasks-----\r\n"Route","???",${points.map(label).join(',')},"???"\r\n`;
    }
  },
  gpx: {
    type: 'application/gpx+xml',
    text(points) {
      const point = (tag: string, { name, lat, lon, altM }: Waypoint) =>
        `<${tag} lat="${lat.toFixed(6)}" lon="${lon.toFixed(6)}">${altM === null ? '' : `<ele>${altM}</ele>`}<name>${xml(name)}</name></${tag}>`;
      return `<?xml version="1.0" encoding="UTF-8"?>\n<gpx version="1.1" creator="AV Layers" xmlns="http://www.topografix.com/GPX/1/1">\n${points.map(p => point('wpt', p)).join('\n')}\n<rte><name>Route</name>\n${points.map(p => point('rtept', p)).join('\n')}\n</rte>\n</gpx>\n`;
    }
  },
  kml: {
    type: 'application/vnd.google-earth.kml+xml',
    text(points) {
      const at = points.map(
        ({ lat, lon, altM }) => `${lon.toFixed(6)},${lat.toFixed(6)}${altM === null ? '' : `,${altM}`}`
      );
      const marks = points
        .map(
          ({ name }, i) =>
            `<Placemark><name>${xml(name)}</name><Point><coordinates>${at[i]}</coordinates></Point></Placemark>`
        )
        .join('\n');
      return `<?xml version="1.0" encoding="UTF-8"?>\n<kml xmlns="http://www.opengis.net/kml/2.2"><Document>\n<Placemark><name>Route</name><LineString><tessellate>1</tessellate><coordinates>${at.join(' ')}</coordinates></LineString></Placemark>\n<Folder><name>Turnpoints</name>\n${marks}\n</Folder></Document></kml>\n`;
    }
  }
};
export const taskFile = (
  format: TaskFormat,
  points: readonly Waypoint[]
): { readonly name: string; readonly type: string; readonly text: string } => ({
  name: `route.${format}`,
  type: FILES[format].type,
  text: FILES[format].text(points.map(point => ({ ...point, lon: lonNear(point.lon, 0) })))
});
