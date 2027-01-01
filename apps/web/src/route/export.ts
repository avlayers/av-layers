/** Export of a route: its turnpoints, as a file for a flight computer or as text. */
import { valueOf } from '@av/feed';
import { TASK_FORMATS } from '@av/client/route/model';
import { taskFile, waypoints, type Waypoint } from '@av/client/route/tasks';
import { isOnlyNamed, latLon } from '@av/pilot';
import { act, define, launchOfTurnpoint, named, S, toast } from '@av/state';
import '../dom/clipboard.ts';
import { saveFile } from '../dom/files.ts';
import { reliefOf } from './flight.ts';

export function turnpoints(): readonly Waypoint[] {
  const { points } = S.route;
  const relief = valueOf(reliefOf(points));
  return waypoints(
    points.map(at => {
      const launch = valueOf(launchOfTurnpoint(at));
      const listed = launch && !isOnlyNamed(launch) ? launch.alt : null;
      const alt = listed ?? relief?.at(...at) ?? null;
      return { ...latLon(at), altM: alt, ...(launch ? { name: launch.name } : {}) };
    })
  );
}
define({
  'route-file'(format) {
    const { name, type, text } = taskFile(named(TASK_FORMATS, format), turnpoints());
    saveFile(new Blob([text], { type }), name);
    toast('file', `Download requested (.${format})`);
  },
  'route-copy'() {
    const lines = turnpoints().map(({ lat, lon }) => `${lat.toFixed(5)}, ${lon.toFixed(5)}`);
    act(`copy-gps:${lines.join('\n')}`);
  }
});
