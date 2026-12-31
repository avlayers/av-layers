/** The glide pane: the path over the ground from the side, the needed and the available glide ratio, and the settings. */
import { UNKNOWN } from '@av/air';
import { signed, type Glide as Line } from '@av/pilot';
import { IconButton, Loading, Svg } from '@av/ui';
import { format } from '../core/format.ts';
import { hasRouteBelow } from '../core/navigation.ts';
import { isShort, isWide } from '../core/size.ts';
import { S } from '../core/state.ts';
import { Head, judged } from '../parts/Head.tsx';
import { useBeat } from '../parts/hooks.ts';
import { NoPicture } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { GOAL_HINT, TapHint } from '../parts/TapHint.tsx';
import './commands.ts';
import './days.ts';
import { Dials, Face } from './dials.tsx';
import { glideNow, type GlideNow } from './model.ts';
import './onmap.ts';
import { glideProfile, glideWingArt } from './profile.ts';
import { glideGround } from './start.ts';
import { glideReason, lengthText } from './texts.ts';
import { GlideValues } from './Values.tsx';
import { asWing } from './wing.ts';

/** Weaker wind along the path is shown as none, m/s. */
const NO_WIND = 0.3;
/** The wind along the path, or at the start without a goal, and what a tap changes. */
function windText({ line, wind }: GlideNow): { readonly value: string; readonly label: string } {
  const { wind: speed } = format();
  if (S.glide.still) return { value: '0', label: 'Still air. Tap: forecast wind' };
  if (wind === null || (line && !line.hasWind)) return { value: UNKNOWN, label: 'No wind forecast. Tap: still air' };
  if (!line) return { value: speed(wind), label: 'Wind at the start. Tap: still air' };
  const { tailwind } = line;
  if (Math.abs(tailwind) < NO_WIND) return { value: '0', label: 'No wind along the path. Tap: still air' };
  return { value: signed(tailwind, speed), label: `${tailwind > 0 ? 'Tailwind' : 'Headwind'}. Tap: still air` };
}
function WindButton({ now }: { readonly now: GlideNow }) {
  const { value, label } = windText(now);
  return (
    <button class="dial" data-act="glide-wind" role="switch" aria-checked={!S.glide.still} aria-label={label}>
      <Face icon="wind" name="Wind" value={value} unit={format().units.wind} />
    </button>
  );
}
/** The time, or the height at the goal while the picture that has it is folded away. */
const restText = ({ minutes, arrivalHeight }: Line): string =>
  S.folded ? signed(arrivalHeight, format().height) : `${Math.max(1, Math.round(minutes))}′`;
const Numbers = ({ now }: { readonly now: GlideNow }) => (
  <output class="numbers">
    {lengthText(now)}
    {now.line && (now.line.ok || !now.line.hasWind) && <small>{now.line.hasWind ? restText(now.line) : '–'}</small>}
  </output>
);
/** Height of the picture, px. */
function pictureHeight(): number {
  if (isWide()) return 220;
  return isShort() ? 112 : 136;
}
function Pictures({ line, now, w }: { readonly line: Line; readonly now: GlideNow; readonly w: number }) {
  const { start, map, zones } = now;
  const land = { start, relief: map.relief, zones };
  const h = pictureHeight();
  useBeat();
  return (
    <>
      <GlideValues now={now} line={line} />
      <div class="glide-picture" data-slide={`glide:${w}`} {...asWing(line)}>
        <Svg of={glideProfile(line, land, w, h)} />
        <Svg of={glideWingArt(line, land, S.glide.along ?? 0, w, h)} />
      </div>
    </>
  );
}
/** While the start or its ground is loading. The goal and the wing can be set already. */
function Waiting() {
  const { from, goal } = S.glide;
  const ground = glideGround();
  return (
    <>
      <Head title={from?.spot?.name || 'Glide'}>
        {from && goal && <output class="numbers">{lengthText({ start: from, goal, line: null })}</output>}
      </Head>
      {goal || ground?.state === 'blank' ? (
        <NoPicture of={ground} />
      ) : (
        <p class="glide-hint">
          <TapHint {...GOAL_HINT} />
          <Loading label="Loading" />
        </p>
      )}
      <div class="dials">
        <Dials />
      </div>
    </>
  );
}
function Glide({ w }: { readonly w: number }) {
  const now = glideNow();
  if (!now) return <Waiting />;
  const { goal, line, start, metres } = now;
  /* to where the reason is, as in a route */
  const act = metres === null ? undefined : `glide-at:${Math.round(metres)}`;
  return (
    <>
      <Head {...judged(now, glideReason(now))} title={start.spot?.name || 'Glide'} act={act}>
        {goal && <Numbers now={now} />}
        {goal && <IconButton act="glide-tune" icon="settings" label="Wing and wind" pressed={S.glide.tuned} />}
        {!hasRouteBelow() && <IconButton act="glide-route" icon="route" label="Create route" word="Route" />}
        <IconButton act="show:share" icon="share" label="Share" />
      </Head>
      {line && <Pictures line={line} now={now} w={w} />}
      {!goal && (
        <p class="glide-hint">
          <TapHint {...GOAL_HINT} />
        </p>
      )}
      {/* with a goal the answer is in the picture, and the dials would repeat its values */}
      {(!goal || S.glide.tuned) && (
        <div class="dials">
          <Dials />
          <WindButton now={now} />
        </div>
      )}
    </>
  );
}

function deselect(): boolean {
  if (S.glide.along === null) return false;
  S.glide.along = null;
  return true;
}
export const glidePane: PaneView = { Body: Glide, folds: true, deselect };
