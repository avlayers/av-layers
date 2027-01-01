/** V2's 3D console: the shared `@av/route3d/console` with v2 units, icons and commands (`data-act`). */
import { valueOf } from '@av/feed';
import { passingAt, pointName, signed } from '@av/pilot';
import { Route3DConsole, type Route3DIcon, type Route3DReadout } from '@av/route3d/console';
import type { Route3DTelemetry } from '@av/route3d/contract';
import { format, S } from '@av/state/view';
import { paneIcons } from '@av/tokens/pane-icons';
import { Icon } from '@av/ui';
import { Credit } from '../map/Credit.tsx';
import { metresNow, reliefOf, routeNow } from '../route/flight.ts';
import { v2Format } from './route3d-adapter.ts';

const ICON = { play: 'play', pause: 'pause', settings: 'settings', warn: paneIcons.hazard } as const;
const icon = (id: Route3DIcon) => <Icon id={ICON[id]} size="sm" />;

/** Height, clearance and wind as the 2D line has them, and the wing's own where it circles above one place on the line. */
function airborne(t: Route3DTelemetry, pass: ReturnType<typeof passingAt> | null) {
  const own = {
    altM: t.altM,
    aglM: t.aglM,
    wind: t.windSpeedMps === null ? null : { speed: t.windSpeedMps, from: t.windFromDeg }
  };
  if (!pass || pass.z === null || t.phase === 'thermal' || t.phase === 'dwell') return own;
  const ground = valueOf(reliefOf(S.route.points))?.at(...pass.at) ?? null;
  return {
    altM: pass.z,
    aglM: ground === null ? t.aglM : Math.max(0, pass.z - ground),
    wind: pass.stretch.wind ?? own.wind
  };
}

function readout(t: Route3DTelemetry): Route3DReadout {
  const fmt = format();
  const isPlace = t.phase === 'point';
  const flown = isPlace ? null : routeNow();
  const pass = flown ? passingAt(flown, metresNow() ?? t.metres) : null;
  const { altM, aglM, wind } = airborne(t, pass);
  const [alt = '', altUnit = ''] = isPlace
    ? v2Format()
        .top(altM, t.groundM)
        .split(/ (?=\S+$)/)
    : [fmt.height(altM), fmt.units.height];
  return {
    clock: t.timeMs === null ? '–' : fmt.clock(pass ? pass.t : S.t),
    speed: fmt.wind(t.groundSpeedMps),
    speedUnit: fmt.units.wind,
    course: pointName(t.courseDeg),
    vario: t.varioMps === null ? null : signed(t.varioMps, fmt.climb),
    varioUnit: fmt.units.climb,
    alt,
    altUnit,
    agl: fmt.rise(aglM),
    wind: wind && fmt.wind(wind.speed),
    windFrom: wind && wind.from !== null ? pointName(wind.from) : null,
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
