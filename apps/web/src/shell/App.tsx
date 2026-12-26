/** The root component. It is drawn again after every change of the state. */
import { useEffect } from 'preact/hooks';
import { land } from '@av/tokens';
import { Icon, Loading } from '@av/ui';
import { render } from '../core/frames.ts';
import { lazy, loaded } from '../core/lazy.ts';
import { isStill } from '../core/motion.ts';
import { isLoadingCommand } from '../core/run.ts';
import { BIG, isLandscape, isShort, isWide, paneWidth } from '../core/size.ts';
import { isDarkPage, S, type Message } from '../core/state.ts';
import { MapView } from '../map/MapView.tsx';
import { ReliefView } from '../parts/doors.tsx';
import { Reading } from '../parts/Reading.tsx';
import { Cover } from './Cover.tsx';
import { Phone } from './Phone.tsx';

/** The wide layout is loaded only on wide screens. */
const wide = lazy(async () => (await import('./wide/Wide.tsx')).Wide);
const RETRY_MS = 3000;
function WideLayout() {
  const Wide = loaded(wide, () => {
    setTimeout(render, RETRY_MS);
  });
  return Wide && <Wide />;
}
function Toast({ of: { icon, words, text, undo, done } }: { readonly of: Message }) {
  const content = (
    <>
      <Icon id={icon} />
      {text ?? (!undo && <Icon id={done ? 'check' : 'close'} bold />)}
    </>
  );
  if (!undo)
    return (
      <div class="toast">
        {content}
        {words !== text && <span class="sr-only">{words}</span>}
      </div>
    );
  return (
    <button class="toast" data-act={undo} aria-label={`${words}. Undo`}>
      {content}
      <Icon id="undo" />
    </button>
  );
}
/** A boolean data attribute. */
const flag = (is: boolean): '' | undefined => (is ? '' : undefined);
const px = (value: number): string => `${value}px`;
/** The status bar of an installed app continues the map. */
function useStatusBar(): void {
  const color = land[S.theme].back;
  useEffect(() => {
    document.querySelector('meta[name=theme-color]')?.setAttribute('content', color);
  }, [color]);
}
export function App() {
  const { showsNames, pane, full } = S;
  useStatusBar();
  const isBig = isWide();
  return (
    <div
      class="app"
      data-look={isDarkPage() ? 'dark' : 'light'}
      data-wide={flag(isBig)}
      data-landscape={flag(isLandscape())}
      data-short={flag(isShort())}
      /* in landscape the buttons are in a row, without room for names */
      data-hello={flag(showsNames && !pane && !full && !isLandscape())}
      data-still={flag(isStill())}
      /* sizes that drawings and stylesheets share */
      style={
        isBig
          ? { '--list': px(BIG.list), '--side': px(BIG.side), '--layers': px(BIG.layers), '--days': px(BIG.days) }
          : { '--side': px(paneWidth()) }
      }
    >
      <MapView />
      <ReliefView />
      {isBig ? <WideLayout /> : <Phone />}
      <Reading />
      {full && isBig && <i class="page-veil" data-act="shut:all" />}
      {full && <Cover key={full} id={full} />}
      {isLoadingCommand() && <Loading label="Loading" />}
      {/* always present, so screen readers announce its changes */}
      <div role="status">{S.message && <Toast of={S.message} />}</div>
    </div>
  );
}
