/** Export of a route: a QR code and a link for XCTrack, task files, and coordinates to copy. */
import type { ComponentChildren } from 'preact';
import { useMemo } from 'preact/hooks';
import { encode } from 'uqr';
import { TASK_FORMATS } from '@av/client/route/model';
import { xctrackCode, xctrackLink } from '@av/client/route/tasks';
import type { Areas, SavedArea } from '@av/feed';
import { drawingParts, path, type DrawingParts } from '@av/sky/svg';
import { isOnline, S } from '@av/state/view';
import { Icon, IconButton, Svg, Switch } from '@av/ui';
import { paneIcons } from '@av/tokens/pane-icons';
import { turnpoints } from './export.ts';
import { isOffline, keptArea, offlineAreas } from './offline.ts';

/** Size of the QR code, px, and its quiet zone in modules. */
const CODE = 168;
const QUIET = 3;
/** Null if the text is too long for a QR code. */
function qrCode(text: string): DrawingParts | null {
  try {
    const { data, size } = encode(text, { border: 0 });
    const modules = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])));
    const wide = size + 2 * QUIET;
    const sheet = { width: CODE, height: CODE, view: [-QUIET, -QUIET, wide, wide] } as const;
    return drawingParts('qr-code', { ...sheet, label: 'QR code for XCTrack' }, path('', modules.join('')));
  } catch {
    return null;
  }
}
/** The state of the kept route's area: what it shows, and what a screen reader says. */
function held(area: SavedArea | null, fits: boolean): readonly [ComponentChildren, string] {
  if (!fits) return [<small data-care="">Too wide</small>, 'too wide'];
  if (!area) return [null, ''];
  const { status, progress, routeDays } = area;
  if (status === 'active') {
    const share = `${Math.floor((progress ?? 0) * 100)}%`;
    return [<small>{share}</small>, share];
  }
  if (status === 'waiting') return [<Icon id="clock" size="xs" />, 'waiting'];
  if (status === 'stopped') return [<small data-care="">Stopped</small>, 'stopped'];
  const empty = routeDays?.held === 0;
  const label = routeDays ? `${routeDays.held} of ${routeDays.total} days` : 'downloaded';
  return [
    <small data-care={empty ? '' : undefined}>
      {!empty && <Icon id={paneIcons.check} size="xs" />}
      {routeDays && `${routeDays.held}/${routeDays.total} d`}
    </small>,
    routeDays && !empty ? `downloaded, ${label}` : label
  ];
}
/** Keeps the route offline, with v1. */
function Offline({ areas }: { readonly areas: Areas }) {
  const { points } = S.route;
  const area = keptArea(areas, points);
  const [shown, said] = held(area, areas.routeFits(points));
  return (
    <div class="route-offline">
      <Switch act="route-offline" label={said ? `Keep offline, ${said}` : 'Keep offline'} on={isOffline(points)}>
        <Icon id="save" />
        <span>Offline {shown}</span>
      </Switch>
      {/* offline a retry could not start */}
      {area?.status === 'stopped' && isOnline() && (
        <IconButton act="area-refresh:route" icon="refresh" label="Retry route download" word="Retry" size="md" />
      )}
    </div>
  );
}
export function Send() {
  const places = turnpoints();
  const text = xctrackCode(places);
  const code = useMemo(() => text && qrCode(text), [text]);
  const areas = offlineAreas();
  return (
    <>
      {areas && <Offline areas={areas} />}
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
    </>
  );
}
