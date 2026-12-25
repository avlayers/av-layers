/** The route onto an instrument: a code to read off the screen, a link that opens XCTrack here, four files, or the bare coordinates. */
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
  type TaskFormat,
  type Waypoint
} from '@av/pilot';
import { light } from '@av/tokens';
import { Icon, Svg } from '@av/ui';
import { act, define, tell } from '../core/run.ts';
import { S } from '../core/state.ts';
import { feed } from '../core/world.ts';
import { reliefOf } from './flight.ts';

/** A turnpoint this close to a launch stands on it, m. Launches are looked up this far around the line, units. */
const SAME_M = 80;
const MARGIN = 2;
/** Turnpoints with the names of the launches they stand on, and the ground under them. */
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
/** Size of the code, px, and the free squares every reader needs around it. */
const CODE = 168;
const QUIET = 3;
/** Any text as a code, or null where it holds too much. */
function codeSvg(words: string): string | null {
  try {
    const { data, size } = encode(words, { border: 0 });
    const squares = data.flatMap((row, y) => row.flatMap((dark, x) => (dark ? [`M${x} ${y}h1v1h-1z`] : [])));
    const wide = size + 2 * QUIET;
    return `<svg width="${CODE}" height="${CODE}" viewBox="${-QUIET} ${-QUIET} ${wide} ${wide}" shape-rendering="crispEdges" role="img" aria-label="Code for XCTrack"><rect x="${-QUIET}" y="${-QUIET}" width="${wide}" height="${wide}" fill="#fff"/><path d="${squares.join('')}" fill="${light.ink}"/></svg>`;
  } catch {
    return null;
  }
}
export function Send() {
  const places = turnpoints();
  const words = xctrackCode(places);
  const code = words && codeSvg(words);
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
/** How long the browser gets to save a file, ms. */
const SAVED_MS = 10_000;
define({
  'route-file'(format) {
    const { name, type, text } = taskFile(format as TaskFormat, turnpoints());
    const url = URL.createObjectURL(new Blob([text], { type }));
    Object.assign(document.createElement('a'), { href: url, download: name }).click();
    setTimeout(() => URL.revokeObjectURL(url), SAVED_MS);
    tell('check', `Saved as ${format}`, { text: `.${format}` });
  },
  'route-copy'() {
    const lines = turnpoints().map(({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    act(`copy:${lines.join('\n')}`);
  }
});
