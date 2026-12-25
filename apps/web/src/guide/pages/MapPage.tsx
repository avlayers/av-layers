/** The symbols of the map, the time bar and the 3D view. */
import { shapes, streamer } from '@av/sky';
import { KNOTS } from '@av/sky/math';
import { path, rect } from '@av/sky/svg';
import { Blank, markSvg, Svg, type MarkKind } from '@av/ui';
import { format } from '../../core/format.ts';
import { here } from '../../layers/here.ts';
import { layerThumb } from '../../layers/thumbs/layers.ts';
import { LAYERS, MAIN } from '../../map/layers.ts';
import { Art, ColorLine, Line, Sign } from '../parts.tsx';
import { BAR, BLANK, CALLS, LAYER, LIVE, RELIEF, WIND, ZONE_KINDS, ZONES } from '../words.ts';

const Call = ({ kind, isSoft }: { readonly kind: MarkKind; readonly isSoft?: boolean }) => (
  <Svg of={markSvg(kind, 'lg', { soft: isSoft })} />
);
const Calls = () => (
  <>
    <h2>Verdicts</h2>
    <Line sign={<Call kind="ok" />} of={CALLS.ok} />
    <Line sign={<Call kind="care" />} of={CALLS.care} />
    <Line sign={<Call kind="no" />} of={CALLS.no} />
    <Line sign={<Call kind="ok" isSoft />} of={CALLS.soft} />
    <Line sign={<Call kind="unknown" />} of={CALLS.unknown} />
    <Line sign={<Blank icon="gust" label="Not available" />} of={BLANK} />
    <Line sign={<Sign id="pin" />} of={CALLS.pin} />
  </>
);
const HILL =
  path('no-hours', 'M2 28h12') +
  path('hill', 'M15 29V24C24 22 30 8 42 6V29Z', { verdict: 'ok' }) +
  path('hill', 'M42 29V6C52 5 58 12 70 24V29Z', { verdict: 'care' });
const BETTER = path('day-turn', 'M-4.5 3.5h9L0 -3.5z');
const TimeBar = () => (
  <>
    <h2>Time bar</h2>
    <Line sign={<Art w={72} h={30} of={HILL} />} of={BAR.hill} />
    <Line
      sign={
        <b class="guide-number">
          Sat
          <Art w={12} h={9} from={[-6, -4.5]} of={BETTER} />
        </b>
      }
      of={BAR.turned}
    />
  </>
);
/** The layers with their pictures from the picker. */
function Layers() {
  const now = here();
  return (
    <>
      <h2>Layers</h2>
      {MAIN.map(id => {
        const entry = LAYER[id];
        if (!entry || id === 'call') return null;
        const thumb = <i class="guide-thumb">{now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}</i>;
        return <Line key={id} sign={thumb} name={LAYERS[id].name} of={entry} />;
      })}
    </>
  );
}
/** Wind speeds, kt. */
const SPEEDS = [0, 5, 10, 15, 50, 65] as const;
const Winds = () => (
  <>
    <h2>Wind</h2>
    <p>
      {WIND.barbs} 10 knots are {format().wind(10 / KNOTS)} {format().units.wind}.
    </p>
    <div class="guide-row">
      {SPEEDS.map(speed => (
        <span key={speed}>
          <Art
            w={44}
            h={44}
            from={[-22, -22]}
            of={shapes.barb(11, 8, { from: 300, speed: speed / KNOTS }, { size: 27 })}
          />
          <b>{speed || '<5'}</b>
        </span>
      ))}
    </div>
    <Line sign={<b class="guide-number">123</b>} of={[WIND.numbers]} />
    <Line sign={<Sign id="peaks" />} of={[WIND.peaks]} />
  </>
);
const READINGS = [
  { fresh: 'live', name: 'Fresh', over: false },
  { fresh: 'aging', name: 'Older', over: false },
  { fresh: 'stale', name: 'Outdated', over: false },
  { fresh: 'live', name: 'Over your limit', over: true }
] as const;
const Stations = () => (
  <>
    <h2>Measured wind</h2>
    <p>{LIVE.what}</p>
    <div class="guide-row">
      {READINGS.map(({ fresh, name, over }) => {
        const wind = over ? { speed: 11, gust: 15, from: 270 } : { speed: 6.5, gust: 9.5, from: 270 };
        return (
          <span key={name}>
            <Art w={70} h={40} from={[-20, -20]} of={streamer(-8, 0, wind, fresh, { over, size: 1.1 })} />
            <b>{name}</b>
          </span>
        );
      })}
    </div>
    <p class="how">{LIVE.where}</p>
  </>
);
const Chip = ({ text }: { readonly text: string }) => <b class="guide-chip">{text}</b>;
function Airspace() {
  const { height } = format();
  return (
    <>
      <h2>Airspace</h2>
      <Line sign={<Chip text={`D ${height(2900)}`} />} of={ZONES.roof} />
      <Line sign={<Chip text={`D 0–${height(900)}`} />} of={ZONES.ground} />
      {ZONE_KINDS.map(([kind, text, how]) => {
        const zone = { zone: kind };
        const art = rect('airspace-area', { width: 52, height: 11 }, zone) + path('airspace-edge', 'M0 11H52', zone);
        return <Line key={kind} sign={<Art w={52} h={22} of={art} />} of={how ? [text, how] : [text]} />;
      })}
    </>
  );
}
const Relief = () => (
  <>
    <h2>3D view</h2>
    <p>{RELIEF.sun}</p>
    {RELIEF.lines.map(([color, text]) => (
      <Line key={color} sign={<ColorLine color={color} />} of={[text]} />
    ))}
    <Line sign={<Sign id="eye" />} of={[RELIEF.stand]} />
  </>
);
export const MapPage = () => (
  <>
    <Calls />
    <TimeBar />
    <Layers />
    <Winds />
    <Stations />
    <Airspace />
    <Relief />
  </>
);
