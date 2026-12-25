/** Layers. One picture colours the map, anything else is laid on top of it. Square scenes: pick one. Round stickers: as many as you like. */
import { Icon, Svg } from '@av/ui';
import { forecastAt } from '../core/bars.ts';
import { render } from '../core/frames.ts';
import { isWide } from '../core/size.ts';
import { OVERLAYS, S, THEMES, type Overlay, type Theme } from '../core/state.ts';
import { slider } from '../core/touch.ts';
import { middle, runAt } from '../core/world.ts';
import { layerReading } from '../map/fields.ts';
import { LAYERS, MAIN } from '../map/layers.ts';
import { OVERLAY_INFO, overlayLack } from '../map/overlays.ts';
import { fullHeight } from '../parts/pane/index.ts';
import type { PaneView } from '../parts/panes.ts';
import { fadeTo } from './commands.ts';
import { Drawn } from './Drawn.tsx';
import { here, type Here } from './here.ts';
import { Models } from './Models.tsx';
import { sceneSvg, type SceneId } from './scenes/index.ts';
import { stickerSvg } from './stickers.ts';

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
const FADE_STEP = 0.1;
slider('fade', {
  move({ x }) {
    fadeTo(x);
    render();
  },
  step: by => fadeTo(S.map.fade + by * FADE_STEP)
});

/* ---- and anything on top ---- */
const Corner = ({ isBlank }: { readonly isBlank: boolean }) => (
  <em>{isBlank ? <Icon id="off" size={13} weight={3} /> : <Icon id="check" size={12} weight={4} />}</em>
);
function Sticker({ id, now }: { readonly id: Overlay; readonly now: Here | null }) {
  const { name, say } = OVERLAY_INFO[id];
  const isOn = S.map[id];
  const isBlank = overlayLack(id)?.state === 'blank';
  return (
    <button
      role="switch"
      aria-checked={isOn}
      aria-label={isBlank ? `${say}, no data right now` : say}
      data-act={`over:${id}`}
      data-blank={isBlank ? '' : undefined}
    >
      <i>
        {now && <Svg of={stickerSvg(id, now.look)} />}
        {(isBlank || isOn) && <Corner isBlank={isBlank} />}
      </i>
      <span>{name}</span>
    </button>
  );
}

/* ---- the map itself ---- */
const LOOKS: Readonly<Record<Theme, { readonly name: string; readonly color: string }>> = {
  stone: { name: 'Stone', color: '#dce3d6' },
  slate: { name: 'Slate', color: '#2b3f55' },
  chart: { name: 'Chart', color: '#f1e6c4' },
  classic: { name: 'Classic', color: '#c3d69b' },
  sat: { name: 'Satellite', color: '#45563a' }
};
function ModelChip() {
  const run = runAt(forecastAt() ?? middle(), S.t);
  const words = run ? `${run.name}, ${run.gridKm} km` : 'none here';
  return (
    <button class="chip" data-act="models" aria-pressed={S.models} aria-label={`Forecast model: ${words}`}>
      {run?.name ?? <Icon id="off" size={18} weight={2.2} />}
    </button>
  );
}
const Looks = () => (
  <div class="looks" role="group" aria-label="The map">
    {THEMES.map(id => (
      <button
        key={id}
        aria-pressed={S.theme === id}
        aria-label={`${LOOKS[id].name} map`}
        data-act={`theme:${id}`}
        style={{ '--c': LOOKS[id].color }}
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
        {OVERLAYS.map(id => (
          <Sticker key={id} id={id} now={now} />
        ))}
      </div>
      <Drawn />
      {S.models && <Models w={w} />}
      <Looks />
    </div>
  );
}
export const layersPane: PaneView = { Body: Layers };
