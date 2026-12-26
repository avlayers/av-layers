/** The layers, the wind, the airspace and the 3D view. */
import { shapes, streamer } from '@av/sky';
import { KNOTS } from '@av/sky/math';
import { path, rect } from '@av/sky/svg';
import { Svg } from '@av/ui';
import { format } from '../../core/format.ts';
import { here } from '../../layers/here.ts';
import { layerThumb } from '../../layers/thumbs/layers.ts';
import { LAYERS, MAIN_COLOURS } from '../../map/layers.ts';
import { zoneWords } from '../../paint/zones.ts';
import { Art, ColorLine, Line, Sign, Text } from '../parts.tsx';
import { LAYER, LIVE, RELIEF, WIND, ZONE_KINDS, ZONES } from '../words.ts';

/** The layers with their pictures from the picker. */
function Layers() {
  const now = here();
  return (
    <>
      <h2>Layers</h2>
      {MAIN_COLOURS.map(id => {
        const thumb = <i class="guide-thumb">{now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}</i>;
        return <Line key={id} sign={thumb} title={LAYERS[id].name} of={LAYER[id]} />;
      })}
    </>
  );
}
/** Wind speeds, kt. */
const SPEEDS = [0, 5, 10, 15, 50, 65] as const;
const Winds = () => (
  <>
    <h2>Wind</h2>
    <Text of={WIND.barbs} />
    {format().units.wind !== 'kt' && <Text of={WIND.knots} isHow />}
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
    <Text of={LIVE.what} />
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
    <Text of={LIVE.where} isHow />
  </>
);
const Chip = ({ text }: { readonly text: string }) => <b class="guide-chip">{text}</b>;
function Airspace() {
  return (
    <>
      <h2>Airspace</h2>
      <Line sign={<Chip text={zoneWords({ cls: 'D' }, [2900, 3900], false)} />} of={ZONES.roof} />
      <Line sign={<Chip text={zoneWords({ cls: 'D' }, [0, 900], true)} />} of={ZONES.ground} />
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
    <Text of={RELIEF.sun} />
    {RELIEF.lines.map(([color, text]) => (
      <Line key={color} sign={<ColorLine color={color} />} of={[text]} />
    ))}
    <Line sign={<Sign id="eye" />} of={[RELIEF.stand]} />
  </>
);
export const MapPage = () => (
  <>
    <Layers />
    <Winds />
    <Stations />
    <Airspace />
    <Relief />
  </>
);
