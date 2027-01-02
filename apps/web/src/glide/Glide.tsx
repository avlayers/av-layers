/** The glide pane: the path over the ground from the side, the needed and the available glide ratio, and the settings. */
import { UNKNOWN } from '@av/air';
import { signed, VERDICTS, type Glide as Line } from '@av/pilot';
import { format, hasRouteBelow, isShort, isWide, S, type Command } from '@av/state/view';
import { IconButton, Loading, Svg } from '@av/ui';
import { Head, judged } from '../parts/Head.tsx';
import { useBeat } from '../parts/hooks.ts';
import { NoPicture } from '../parts/Nothing.tsx';
import type { PaneView } from '../parts/panes.ts';
import { GOAL_HINT, TapHint } from '../parts/TapHint.tsx';
import { deselect } from './commands.ts';
import './days.ts';
import { Dials, Face } from './dials.tsx';
import { glideNow, type GlideNow } from './model.ts';
import './onmap.ts';
import { glideProfile } from './profile.ts';
import { glideGround } from './start.ts';
import { glideReason, lengthText } from './texts.ts';
import { GlideValues } from './Values.tsx';
import { asWing } from './wing.ts';
import { paneIcons } from '@av/tokens/pane-icons';

/** Weaker wind along the path is shown as none, m/s. */
const NO_WIND = 0.3;
/** The wind along the path, or at the start without a goal, and what a tap changes. */
function windText({ line, wind }: GlideNow): { readonly value: string; readonly label: string } {
  const { wind: speed } = format();
  if (S.glide.isWindless) return { value: '0', label: 'Still air. Tap: forecast wind' };
  if (!line && wind !== null) return { value: speed(wind), label: 'Wind at the start. Tap: still air' };
  if (!line?.hasWind) return { value: UNKNOWN, label: 'No wind forecast. Tap: still air' };
  const { tailwind } = line;
  if (Math.abs(tailwind) < NO_WIND) return { value: '0', label: 'No wind along the path. Tap: still air' };
  return { value: signed(tailwind, speed), label: `${tailwind > 0 ? 'Tailwind' : 'Headwind'}. Tap: still air` };
}
function WindButton({ now }: { readonly now: GlideNow }) {
  const { value, label } = windText(now);
  return (
    <button class="dial" data-act="glide-wind" role="switch" aria-checked={!S.glide.isWindless} aria-label={label}>
      <Face icon="wind" name="Wind" value={value} unit={format().units.wind} />
    </button>
  );
}
/** The time, or the height at the goal while the picture that has it is folded away. */
const restText = ({ minutes, arrivalHeight }: Line): string =>
  S.isFolded ? signed(arrivalHeight, format().height) : `${Math.max(1, Math.round(minutes))}′`;
const Numbers = ({ now }: { readonly now: GlideNow }) => (
  <span class="numbers">
    {lengthText(now)}
    {now.line && (now.line.ok || !now.line.hasWind) && <small>{now.line.hasWind ? restText(now.line) : '–'}</small>}
  </span>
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
  const { art, hits, wing } = glideProfile(line, land, w, h);
  useBeat();
  return (
    <>
      <GlideValues now={now} line={line} />
      <div class="glide-picture" data-slide={`glide:${w}`}>
        <Svg of={art} hits={hits} surface={asWing(line)} />
        <Svg of={wing(S.glide.along ?? 0)} />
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
        {from && goal && <span class="numbers">{lengthText({ start: from, goal, line: null })}</span>}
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
  const act: Command | undefined = metres === null ? undefined : `glide-at:${Math.round(metres)}`;
  return (
    <>
      <Head {...judged(now, glideReason(now))} title={start.spot?.name || 'Glide'} act={act}>
        {goal && <Numbers now={now} />}
        {goal && <IconButton act="glide-tune" icon="settings" label="Wing and wind" pressed={S.glide.tuned} />}
        {!hasRouteBelow() && <IconButton act="glide-route" icon="route" label="Create route" word="Route" />}
        <IconButton act="show:share" icon={paneIcons.share} label="Share" />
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

/** The verdict for screen readers, said when it changes. A focused dial says its own value; the head says why a verdict is loading or missing. */
function Verdict() {
  const now = glideNow();
  return (
    <p class="sr-only" role="status">
      {now && now.verdict !== 'unknown' && VERDICTS[now.verdict]}
    </p>
  );
}
/** The verdict stays mounted while the pane swaps between waiting and the glide. */
const Body = ({ w }: { readonly w: number }) => (
  <>
    <Glide w={w} />
    <Verdict />
  </>
);
export const glidePane: PaneView = { Body, folds: true, deselect };
