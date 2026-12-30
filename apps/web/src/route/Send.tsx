/** Export of a route: a QR code and a link for XCTrack, task files, and coordinates to copy. */
import { encode } from 'uqr';
import { valueOf } from '@av/feed';
import { TASK_FORMATS } from '@av/client/route/model';
import { taskFile, waypoints, xctrackCode, xctrackLink, type Waypoint } from '@av/client/route/tasks';
import { latLon } from '@av/pilot';
import { drawing, path } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { saveFile } from '../core/files.ts';
import { act, define, named, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { launchOfTurnpoint } from '../core/placeat.ts';
import { reliefOf } from './flight.ts';

function turnpoints(): readonly Waypoint[] {
  const { points } = S.route;
  const relief = valueOf(reliefOf(points));
  return waypoints(
    points.map(at => {
      const launch = valueOf(launchOfTurnpoint(at));
      const alt = launch?.alt ?? relief?.at(...at) ?? null;
      return { ...latLon(at), altM: alt, ...(launch ? { name: launch.name } : {}) };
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
        <span class="send-none" style={{ '--code': `${CODE}px` }}>
          <Icon id="phone" size="xl" />
        </span>
      )}
      <div>
        <a class="button" data-tone="plan" href={xctrackLink(places)} target="_blank" rel="noreferrer">
          <Icon id="phone" />
          XCTrack
        </a>
        <button class="button" data-act="route-copy">
          <Icon id="copy" />
          Coordinates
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
define({
  'route-file'(format) {
    const { name, type, text } = taskFile(named(TASK_FORMATS, format), turnpoints());
    saveFile(new Blob([text], { type }), name);
    toast('file', `Saved as .${format}`);
  },
  'route-copy'() {
    const lines = turnpoints().map(({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    act(`copy-gps:${lines.join('\n')}`);
  }
});
