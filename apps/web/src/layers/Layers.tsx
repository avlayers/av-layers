/** Layers. One picture colours the map, anything else is laid on top of it. Square scenes: pick one. Round stickers: as many as you like. */
import { Icon, Svg } from '@av/ui';
import { forecastAt } from '../core/bars.ts';
import { render } from '../core/run.ts';
import { isWide } from '../core/size.ts';
import { S, type Theme } from '../core/state.ts';
import { dayOf } from '../core/time.ts';
import { slider } from '../core/touch.ts';
import { feed, isNow, middle, runOn, viewBox } from '../core/world.ts';
import { fieldAt, layerReading, windReading } from '../map/fields.ts';
import { LAYERS, MAIN } from '../map/layers.ts';
import { fullHeight } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { fadeTo } from './commands.ts';
import { Drawn } from './Drawn.tsx';
import { here, type Here } from './here.ts';
import { Models } from './Models.tsx';
import { sceneSvg, type SceneId } from './scenes/index.ts';
import { stickerSvg, type OverId } from './stickers.ts';

/* ---- one colour ---- */
interface SceneProps {
  readonly id: SceneId;
  readonly isOpen: boolean;
  /** The place its picture speaks for. */
  readonly now: Here | null;
}
/** A layer with nothing to show right now says so before anybody taps it. */
function Scene({ id, isOpen, now }: SceneProps) {
  const info = id === 'call' ? null : LAYERS[id];
  const isBlank = id !== 'call' && layerReading(id).state === 'blank';
  const name = info?.name ?? 'No colour, just the map';
  return (
    <button
      aria-pressed={isOpen}
      aria-label={isBlank ? `${name}, no data for this hour` : name}
      data-act={`layer:${id}`}
      data-blank={isBlank ? '' : undefined}
    >
      <i>
        {now && <Svg of={sceneSvg(id, now.look, now.spot)} />}
        {isBlank && <Icon id="off" size={22} weight={2.2} />}
      </i>
      <span>{info?.short ?? 'Plain'}</span>
    </button>
  );
}
function Fade() {
  const share = Math.round(S.map.fade * 100);
  return (
    <div
      class="fade"
      data-slide="fade"
      role="slider"
      tabIndex={0}
      aria-label="See through the colours"
      aria-valuenow={share}
      style={{ '--share': `${share}%` }}
    >
      <i />
      <b />
    </div>
  );
}
slider('fade', {
  move({ x }) {
    fadeTo(x);
    render();
  }
});

/* ---- and anything on top ---- */
interface Over {
  readonly id: OverId;
  readonly name: string;
  readonly say: string;
  /** Has nothing to show right now. */
  readonly isBlank?: () => boolean;
}
const OVERS: readonly Over[] = [
  { id: 'launches', name: 'Launches', say: 'Launches, checked against your limits' },
  {
    id: 'live',
    name: 'Live',
    say: 'Wind measured right now',
    isBlank: () => isNow() && feed().stations(viewBox()).state === 'blank'
  },
  { id: 'wind', name: 'Wind', say: 'Wind at a height', isBlank: () => windReading().state === 'blank' },
  { id: 'rain', name: 'Rain', say: 'Rain and storms', isBlank: () => fieldAt('rain', S.t).state === 'blank' },
  { id: 'cloud', name: 'Cloud', say: 'Cloud', isBlank: () => fieldAt('cover', S.t).state === 'blank' },
  { id: 'airspace', name: 'Airspace', say: 'Airspace' },
  { id: 'meeting', name: 'Lift lines', say: 'Convergence: where two winds meet' },
  { id: 'pressure', name: 'Pressure', say: 'Pressure lines' }
];
const Corner = ({ isBlank }: { readonly isBlank: boolean }) => (
  <em>{isBlank ? <Icon id="off" size={13} weight={3} /> : <Icon id="check" size={12} weight={4} />}</em>
);
function Sticker({
  of: { id, name, say, isBlank = () => false },
  now
}: {
  readonly of: Over;
  readonly now: Here | null;
}) {
  const isOn = S.map[id];
  const blank = isBlank();
  return (
    <button
      role="switch"
      aria-checked={isOn}
      aria-label={blank ? `${say}, no data right now` : say}
      data-act={`over:${id}`}
      data-blank={blank ? '' : undefined}
    >
      <i>
        {now && <Svg of={stickerSvg(id, now.look)} />}
        {(blank || isOn) && <Corner isBlank={blank} />}
      </i>
      <span>{name}</span>
    </button>
  );
}

/* ---- the map itself ---- */
const THEMES: readonly { readonly id: Theme; readonly color: string; readonly name: string }[] = [
  { id: 'stone', color: '#dce3d6', name: 'Stone' },
  { id: 'slate', color: '#2b3f55', name: 'Slate' },
  { id: 'chart', color: '#f1e6c4', name: 'Chart' },
  { id: 'classic', color: '#c3d69b', name: 'Classic' },
  { id: 'sat', color: '#45563a', name: 'Satellite' }
];
function ModelChip() {
  const run = runOn(dayOf(S.t), forecastAt() ?? middle());
  const words = run ? `${run.name}, ${run.gridKm} km` : 'none here';
  return (
    <button class="chip" data-act="models" aria-pressed={S.models} aria-label={`Forecast model: ${words}`}>
      {run?.name ?? <Icon id="off" size={18} weight={2.2} />}
    </button>
  );
}
const Looks = () => (
  <div class="looks">
    {THEMES.map(({ id, color, name }) => (
      <button
        key={id}
        aria-pressed={S.theme === id}
        aria-label={`${name} map`}
        data-act={`theme:${id}`}
        style={{ '--c': color }}
      >
        <i />
      </button>
    ))}
    <span />
    <button class="chip" data-act="relief" aria-pressed={S.relief}>
      3D
    </button>
    <ModelChip />
    <button class="chip" data-act="frame" aria-label="Save this area for no signal">
      <Icon id="save" size={20} weight={2.3} />
    </button>
  </div>
);
function Layers({ w }: { readonly w: number }) {
  const now = here();
  const open = S.map.bare ? 'call' : S.map.layer;
  return (
    <div class="layers" data-scroll style={{ '--most': isWide() ? 'none' : `${fullHeight()}px` }}>
      <div class="scenes">
        {MAIN.map(id => (
          <Scene key={id} id={id} isOpen={open === id} now={now} />
        ))}
      </div>
      <div class="and">
        <b>+</b>
        {open === 'call' ? <span /> : <Fade />}
      </div>
      <div class="stickers">
        {OVERS.map(over => (
          <Sticker key={over.id} of={over} now={now} />
        ))}
      </div>
      <Drawn />
      {S.models && <Models w={w} />}
      <Looks />
    </div>
  );
}
export const layersPane: PaneView = { Body: Layers };
