/** The map: calls, the bar of time, colours, wind, stations, airspace, and the mountains from the side. */
import { shapes, streamer } from '@av/sky';
import { KNOTS } from '@av/sky/math';
import { Blank, markSvg, Svg, type MarkKind } from '@av/ui';
import { U } from '../../core/world.ts';
import { here } from '../../layers/here.ts';
import { sceneSvg } from '../../layers/scenes/index.ts';
import { LAYERS, MAIN } from '../../map/layers.ts';
import { INK } from '../../paint/text.ts';
import { Art, Line, Ring, Sign } from '../parts.tsx';
import { BAR, BLANK, CALLS, LAYER, LIVE, RELIEF, WIND, ZONE_KINDS, ZONES } from '../words.ts';

const Call = ({ kind, isSoft }: { readonly kind: MarkKind; readonly isSoft?: boolean }) => (
  <Svg of={markSvg(kind, 34, isSoft)} />
);
const Calls = () => (
  <>
    <h2>Can I launch?</h2>
    <Line sign={<Call kind="ok" />} said={CALLS.ok} />
    <Line sign={<Call kind="care" />} said={CALLS.care} />
    <Line sign={<Call kind="no" />} said={CALLS.no} />
    <Line sign={<Call kind="ok" isSoft />} said={CALLS.soft} />
    <Line sign={<Call kind="unknown" />} said={CALLS.unknown} />
    <Line sign={<Blank icon="gust" label="Nobody serves this here yet" />} said={BLANK} />
    <Line sign={<Sign id="pin" />} said={CALLS.pin} />
  </>
);
const HILL =
  '<path d="M2 28h12" stroke="var(--wm-no)" stroke-width="3"/><path d="M15 29V24C24 22 30 8 42 6V29Z" fill="var(--wm-ok)"/><path d="M42 29V6C52 5 58 12 70 24V29Z" fill="var(--wm-care)"/>';
const BETTER = `<path d="M-4.500 3.500h9L0 -3.500z" fill="${INK}"/>`;
const TimeBar = () => (
  <>
    <h2>The bar of time</h2>
    <Line sign={<Art w={72} h={30} of={HILL} />} said={BAR.hill} />
    <Line
      sign={
        <b class="guide-number">
          Sat
          <Art w={12} h={9} box="-6 -4.5 12 9" of={BETTER} />
        </b>
      }
      said={BAR.turned}
    />
  </>
);
/** Each layer with its scene from the picker, drawn from the hour on the bar. */
function Colours() {
  const now = here();
  return (
    <>
      <h2>One colour at a time</h2>
      {MAIN.map(id => {
        const said = LAYER[id];
        if (!said || id === 'call') return null;
        const scene = <i class="guide-scene">{now && <Svg of={sceneSvg(id, now.look, now.spot)} />}</i>;
        return <Line key={id} sign={scene} name={LAYERS[id].name} said={said} />;
      })}
    </>
  );
}
/** Barbs from calm air to a gale, in knots. */
const SPEEDS = [0, 5, 10, 15, 50, 65] as const;
const PEAKS = '<path d="M8 4l5 7.500H3z" fill="#f0b400"/><path d="M17 21l-5-7.500h10z" fill="#2f7ec0"/>';
const Winds = () => (
  <>
    <h2>Wind</h2>
    <p>
      {WIND.barbs} 10 knots are {U().wind(10 / KNOTS)} {U().units.wind}.
    </p>
    <div class="guide-row">
      {SPEEDS.map(speed => (
        <span key={speed}>
          <Art w={44} h={44} box="-22 -22 44 44" of={shapes.barb(11, 8, 300, speed / KNOTS, INK, { size: 27 })} />
          <b>{speed || '<5'}</b>
        </span>
      ))}
    </div>
    <Line sign={<b class="guide-number">123</b>} said={[WIND.numbers]} />
    <Line sign={<Art w={34} h={34} box="0 0 26 24" of={PEAKS} />} said={[WIND.peaks]} />
  </>
);
const READINGS = [
  { fresh: 'live', name: 'Fresh', over: false },
  { fresh: 'aging', name: 'Older', over: false },
  { fresh: 'stale', name: 'Too old', over: false },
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
            <Art w={70} h={40} box="-20 -20 70 40" of={streamer(-8, 0, wind, fresh, { over, size: 1.1 })} />
            <b>{name}</b>
          </span>
        );
      })}
    </div>
    <p class="how">{LIVE.where}</p>
  </>
);
const Chip = ({ words }: { readonly words: string }) => <b class="guide-chip">{words}</b>;
function Airspace() {
  const { height } = U();
  return (
    <>
      <h2>Airspace</h2>
      <Line sign={<Chip words={`D ${height(2900)}`} />} said={ZONES.roof} />
      <Line sign={<Chip words={`D 0–${height(900)}`} />} said={ZONES.ground} />
      {ZONE_KINDS.map(([kind, text, how]) => {
        const { ink, dash } = shapes.ZONES[kind];
        const edge = `<rect width="52" height="11" fill="${ink}" fill-opacity=".12"/><path d="M0 11H52" stroke="${ink}" stroke-width="2.600"${dash ? ` stroke-dasharray="${dash}"` : ''}/>`;
        return <Line key={kind} sign={<Art w={52} h={22} of={edge} />} said={how ? [text, how] : [text]} />;
      })}
    </>
  );
}
const Relief = () => (
  <>
    <h2>3D</h2>
    <p>{RELIEF.sun}</p>
    {RELIEF.lines.map(([color, text]) => (
      <Line key={color} sign={<Ring color={color} />} said={[text]} />
    ))}
    <Line sign={<Sign id="eye" />} said={[RELIEF.stand]} />
  </>
);
export const MapPage = () => (
  <>
    <Calls />
    <TimeBar />
    <Colours />
    <Winds />
    <Stations />
    <Airspace />
    <Relief />
  </>
);
