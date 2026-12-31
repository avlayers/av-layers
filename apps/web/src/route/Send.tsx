/** Export of a route: a QR code and a link for XCTrack, task files, and coordinates to copy. */
import { encode } from 'uqr';
import { TASK_FORMATS } from '@av/client/route/model';
import { xctrackCode, xctrackLink } from '@av/client/route/tasks';
import { drawing, path } from '@av/sky/svg';
import { Icon, Svg } from '@av/ui';
import { turnpoints } from './export.ts';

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
