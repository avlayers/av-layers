/** The route onto an instrument: a code to read off the screen, a link that opens XCTrack here, four files, or the bare coordinates. */
import { encode } from 'uqr';
import { valueOf } from '@av/feed';
import {
  distance,
  latLon,
  TASK_FORMATS,
  taskFile,
  waypoints,
  xctrackCode,
  xctrackLink,
  type TaskFormat,
  type Waypoint
} from '@av/pilot';
import { light } from '@av/tokens';
import { Icon, Svg } from '@av/ui';
import { act, define, toast } from '../core/run.ts';
import { S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { reliefOf } from './model.ts';

const SAME_M = 80;
const QUIET = 3;
/** Turnpoints with the names of the launches they stand on, and the ground under them. */
function points(): readonly Waypoint[] {
  const { points: line } = S.route;
  const relief = valueOf(reliefOf(line));
  const xs = line.map(([x]) => x);
  const ys = line.map(([, y]) => y);
  const launches =
    valueOf(feed().launches([Math.min(...xs) - 2, Math.min(...ys) - 2, Math.max(...xs) + 2, Math.max(...ys) + 2])) ??
    [];
  return waypoints(
    line.map(at => {
      const launch = launches.find(spot => distance(spot.at, at) < SAME_M);
      return { ...latLon(at), alt: launch?.alt ?? relief?.at(...at) ?? null, ...(launch ? { name: launch.name } : {}) };
    })
  );
}
/** A code of any text in the ink of the page, or null where it holds too much. */
function codeSvg(words: string, size: number, say: string): string | null {
  try {
    const { data, size: n } = encode(words, { border: 0 });
    const path = data.map((row, y) => row.map((dark, x) => (dark ? `M${x} ${y}h1v1h-1z` : '')).join('')).join('');
    return `<svg width="${size}" height="${size}" viewBox="${-QUIET} ${-QUIET} ${n + 2 * QUIET} ${n + 2 * QUIET}" shape-rendering="crispEdges" role="img" aria-label="${say}"><rect x="${-QUIET}" y="${-QUIET}" width="${n + 2 * QUIET}" height="${n + 2 * QUIET}" fill="#fff"/><path d="${path}" fill="${light.ink}"/></svg>`;
  } catch {
    return null;
  }
}
export function Send() {
  const places = points();
  const words = xctrackCode(places);
  const code = words && codeSvg(words, 168, 'Code for XCTrack');
  return (
    <div class="send">
      {code ? (
        <Svg of={code} />
      ) : (
        <span class="send-none">
          <Icon id="phone" size={34} />
        </span>
      )}
      <div>
        <a class="button" data-tone="plan" href={xctrackLink(places)} target="_blank" rel="noreferrer">
          <Icon id="phone" size={20} weight={2.1} />
          XCTrack
        </a>
        <button class="button" data-act="route-copy" aria-label="Copy the coordinates">
          <Icon id="copy" size={21} weight={2.1} />
        </button>
        {TASK_FORMATS.map(format => (
          <button key={format} class="button" data-act={`route-file:${format}`}>
            <Icon id="file" size={20} weight={2.1} />.{format}
          </button>
        ))}
      </div>
    </div>
  );
}
define({
  'route-file'(format) {
    const { name, type, text } = taskFile(format as TaskFormat, points());
    const url = URL.createObjectURL(new Blob([text], { type }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
    toast('check', `.${format}`);
  },
  'route-copy'() {
    act(
      `copy:${points()
        .map(({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`)
        .join('\n')}`
    );
  }
});
