/** Export of a route: a QR code and a link for XCTrack, task files, and coordinates to copy. */
import { encode } from 'uqr';
import { valueOf } from '@av/feed';
import {
  boxOf,
  distance,
  latLon,
  TASK_FORMATS,
  taskFile,
  waypoints,
  xctrackCode,
  xctrackLink,
  type Waypoint
} from '@av/pilot';
import { drawing, path } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { feed } from '../core/feed.ts';
import { act, define, named, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { reliefOf } from './flight.ts';

/** A turnpoint this close to a launch has its name, m. Launches are searched this far around the line, world units. */
const SAME_M = 80;
const MARGIN = 2;
function turnpoints(): readonly Waypoint[] {
  const { points } = S.route;
  const relief = valueOf(reliefOf(points));
  const launches = valueOf(feed().launches(boxOf(points, MARGIN))) ?? [];
  return waypoints(
    points.map(at => {
      const launch = launches.find(spot => distance(spot.at, at) < SAME_M);
      const alt = launch?.alt ?? relief?.at(...at) ?? null;
      return { ...latLon(at), alt, ...(launch ? { name: launch.name } : {}) };
    })
  );
}
/** Size of the QR code, px, and its quiet zone in modules. */
const CODE = 168;
const QUIET = 3;
/** Null if the text is too long for a QR code. */
function qrCode(text: string): string | null {
  try {
    const { data, size } = encode(text, { border: 0 });
    const modules = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])));
    const wide = size + 2 * QUIET;
    const sheet = { width: CODE, height: CODE, view: [-QUIET, -QUIET, wide, wide] } as const;
    return drawing('qr-code', { ...sheet, label: 'QR code for XCTrack' }, path('', modules.join('')));
  } catch {
    return null;
  }
}
export function Send() {
  const places = turnpoints();
  const text = xctrackCode(places);
  const code = text && qrCode(text);
  return (
    <div class="send">
      {code ? (
        <Svg of={code} />
      ) : (
        <span class="send-none">
          <Icon id="phone" size="xl" />
        </span>
      )}
      <div>
        <a class="button" data-tone="plan" href={xctrackLink(places)} target="_blank" rel="noreferrer">
          <Icon id="phone" />
          XCTrack
        </a>
        <button class="button" data-act="route-copy" aria-label="Copy the coordinates">
          <Icon id="copy" />
        </button>
        {TASK_FORMATS.map(format => (
          <button key={format} class="button" data-act={`route-file:${format}`}>
            <Icon id="file" />.{format}
          </button>
        ))}
      </div>
    </div>
  );
}
/** Time for the browser to save a file, ms. */
const SAVED_MS = 10_000;
define({
  'route-file'(format) {
    const { name, type, text } = taskFile(named(TASK_FORMATS, format), turnpoints());
    const url = URL.createObjectURL(new Blob([text], { type }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
    toast('check', `Saved as ${format}`, { text: `.${format}` });
  },
  'route-copy'() {
    const lines = turnpoints().map(({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    act(`copy:${lines.join('\n')}`);
  }
});
