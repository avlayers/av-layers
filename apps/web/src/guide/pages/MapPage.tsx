/** The layers, the wind, the airspace and the 3D view. */
import { path, rect } from '@av/sky/svg';
import { drawn } from '@av/tokens';
import { hatch, Svg } from '@av/ui';
import { zoneWords } from '@av/charts';
import { format } from '@av/state/view';
import { here } from '../../layers/here.ts';
import { layerThumb } from '../../layers/thumbs/layers.ts';
import { COLOURS, LAYERS } from '../../map/layers.ts';
import { Art, Barbs, ColorLine, Line, Sign, Text } from '../parts.tsx';
import { HATCHED, LAYER, MEETING, RELIEF, WIND, XC_HAZARD, ZONE_KINDS, ZONES } from '../words.ts';

const HATCH = { w: 52, h: 26 };
/** Double-diagonal red cross-hatch swatch matching `drawn.xcHazard`. */
const xcHazardSwatch = (): string => {
  const step = 8;
  const lines: string[] = [];
  for (let s = step; s < HATCH.w + HATCH.h; s += step) lines.push(`M${s} 0L${s - HATCH.h} ${HATCH.h}`);
  for (let d = -HATCH.h; d < HATCH.w; d += step) lines.push(`M${d} 0L${d + HATCH.h} ${HATCH.h}`);
  return path('hatch', lines.join(''), { hazard: true });
};
/** The layers with their pictures from the picker. */
function Layers() {
  const now = here();
  return (
    <>
      <h2>Layers</h2>
      {COLOURS.map(id => {
        const thumb = <i class="guide-thumb">{now && <Svg of={layerThumb(id, now.assessment, now.spot)} />}</i>;
        const { name, isBeta } = LAYERS[id];
        return <Line key={id} sign={thumb} title={isBeta ? `${name}, beta` : name} of={LAYER[id]} />;
      })}
      <Line sign={<Art {...HATCH} of={hatch('guide-hatch', { width: HATCH.w, height: HATCH.h })} />} of={HATCHED} />
      <Line sign={<Art {...HATCH} of={xcHazardSwatch()} />} of={XC_HAZARD} />
    </>
  );
}
const Chip = ({ text }: { readonly text: string }) => <b class="guide-chip">{text}</b>;
function Winds() {
  const { height, units } = format();
  return (
    <>
      <h2>Wind</h2>
      <Line sign={<Chip text="AGL MSL" />} title="Altitude" of={WIND.altitude} />
      <Barbs />
      <Line sign={<Chip text="Speeds" />} of={[WIND.speeds]} />
      <Line sign={<Chip text="Values" />} of={[WIND.numbers]} />
      <Line sign={<Chip text="Min/max" />} of={[WIND.peaks]} />
      <Line sign={<Chip text={`▲ ${height(480)} ${units.height}`} />} title="Map values" of={WIND.point} />
      <Line sign={<ColorLine color={drawn.convergence.thin.color} />} title="Convergence, beta" of={MEETING} />
    </>
  );
}
function Airspace() {
  return (
    <>
      <h2>Airspace</h2>
      <Line sign={<Chip text={zoneWords(format(), { cls: 'D' }, [2900, 3900], false)} />} of={ZONES.roof} />
      <Line sign={<Chip text={zoneWords(format(), { cls: 'D' }, [0, 900], true)} />} of={ZONES.ground} />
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
    {RELIEF.marks.map(([icon, ...entry]) => (
      <Line key={icon} sign={<Sign id={icon} />} of={entry} />
    ))}
  </>
);
export const MapPage = () => (
  <>
    <Layers />
    <Winds />
    <Airspace />
    <Relief />
  </>
);
