/** V2's 3D console: the shared `@av/route3d/console` with v2 units, icons and commands (`data-act`). */
import { valueOf } from '@av/feed';
import { passingAt, pointName, signed } from '@av/pilot';
import { Route3DConsole, type Route3DIcon, type Route3DReadout } from '@av/route3d/console';
import type { Route3DTelemetry } from '@av/route3d/contract';
import { format, S } from '@av/state';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon } from '@av/ui';
import { Credit } from '../map/Credit.tsx';
import { metresNow, reliefOf, routeNow } from '../route/flight.ts';
import { v2Format } from './route3d-adapter.ts';

const ICON = { play: 'play', pause: 'pause', settings: 'settings', warn: paneIcons.hazard } as const;
const icon = (id: Route3DIcon) => <Icon id={ICON[id]} size="sm" />;

/** Height above the ground that the 2D line draws, m. */
function aboveGround(pass: ReturnType<typeof passingAt> | null): number | null {
  const ground = pass && valueOf(reliefOf(S.route.points))?.at(...pass.at);
  return pass?.z == null || ground == null ? null : Math.max(0, pass.z - ground);
}

function readout(t: Route3DTelemetry): Route3DReadout {
  const fmt = format();
  const isPlace = t.phase === 'point';
  const flown = isPlace ? null : routeNow();
  /** The place on the route that the 2D line reads too. */
  const pass = flown ? passingAt(flown, metresNow() ?? t.metres) : null;
  const [alt = '', altUnit = ''] = isPlace
    ? v2Format()
        .top(t.altM, t.groundM)
        .split(/ (?=\S+$)/)
    : [fmt.height(pass?.z ?? t.altM), fmt.units.height];
  return {
    clock: t.timeMs === null ? '–' : fmt.clock(pass ? pass.t : S.t),
    speed: fmt.wind(t.groundSpeedMps),
    speedUnit: fmt.units.wind,
    course: pointName(t.courseDeg),
    vario: t.varioMps === null ? null : signed(t.varioMps, fmt.climb),
    varioUnit: fmt.units.climb,
    alt,
    altUnit,
    agl: fmt.rise(aboveGround(pass) ?? t.aglM),
    wind: t.windSpeedMps === null ? null : fmt.wind(t.windSpeedMps),
    windFrom: t.windFromDeg === null ? null : pointName(t.windFromDeg),
    gust: t.gustMps == null ? null : fmt.gust(t.gustMps)
  };
}

type FlightConsoleProps = Omit<Parameters<typeof Route3DConsole>[0], 'readout' | 'icon' | 'onAct' | 'children'>;

export function FlightConsole(p: FlightConsoleProps) {
  return (
    <Route3DConsole {...p} readout={readout} icon={icon}>
      <Credit />
    </Route3DConsole>
  );
}
