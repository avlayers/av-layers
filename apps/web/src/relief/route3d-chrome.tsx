/** V2's 3D console: the shared `@av/route3d/console` with v2 units, icons and commands (`data-act`). */
import { passingAt, pointName, signed } from '@av/pilot';
import { Route3DConsole, type Route3DIcon, type Route3DReadout } from '@av/route3d/console';
import type { Route3DTelemetry } from '@av/route3d/contract';
import { format, S } from '@av/state';
import { Icon } from '@av/ui';
import { Credit } from '../map/Credit.tsx';
import { metresNow, routeNow } from '../route/flight.ts';

const ICON = { play: 'play', pause: 'pause', settings: 'settings', warn: 'hazard' } as const;
const icon = (id: Route3DIcon) => <Icon id={ICON[id]} size="sm" />;

function readout(t: Route3DTelemetry): Route3DReadout {
  const fmt = format();
  const flown = routeNow();
  const pass = flown ? passingAt(flown, metresNow() ?? t.metres) : null;
  return {
    clock: t.timeMs === null ? '–' : fmt.clock(pass ? pass.t : S.t),
    speed: fmt.wind(t.groundSpeedMps),
    speedUnit: fmt.units.wind,
    course: pointName(t.courseDeg),
    vario: signed(t.varioMps, fmt.climb),
    varioUnit: fmt.units.climb,
    alt: fmt.height(t.altM),
    altUnit: fmt.units.height,
    agl: fmt.height(t.aglM),
    wind: t.windSpeedMps === null ? null : fmt.wind(t.windSpeedMps),
    windFrom: t.windFromDeg === null ? null : pointName(t.windFromDeg),
    gust: t.gustMps == null ? null : fmt.wind(t.gustMps)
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
