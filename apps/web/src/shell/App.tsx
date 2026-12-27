/** The root component. It is drawn again after every change of the state. */
import { useEffect } from 'preact/hooks';
import { loadWithRetry } from '@av/feed';
import { land } from '@av/tokens';
import { Icon, Loading } from '@av/ui';
import { lazy, loaded } from '../core/lazy.ts';
import { isStill } from '../core/motion.ts';
import { isLoadingCommand, toastNotLoaded } from '../core/run.ts';
import { BIG, isLandscape, isShort, isWide, listWidth, paneWidth } from '../core/size.ts';
import { isDarkPage, S, type Message } from '../core/state.ts';
import { MapView } from '../map/MapView.tsx';
import { Pointer } from '../map/Pointer.tsx';
import { ReliefView } from '../parts/doors.tsx';
import { Cover } from './Cover.tsx';
import { Phone } from './Phone.tsx';

/** The wide layout is loaded only on wide screens. */
const loadWide = async () => (await import('./wide/Wide.tsx')).Wide;
const wide = lazy(() => loadWithRetry(loadWide, toastNotLoaded));
function WideLayout() {
  /* it is tried again until it is there */
  const Wide = loaded(wide, () => {});
  return Wide && <Wide />;
}
function Toast({ of: { icon, words, undo } }: { readonly of: Message }) {
  const text = (
    <>
      <Icon id={icon} />
      {words}
    </>
  );
  if (!undo) return <div class="toast">{text}</div>;
  return (
    <button class="toast" data-act={undo} aria-label={`${words}. Undo`}>
      {text}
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
  const { showsNames, isPicking, pane, full } = S;
  useStatusBar();
  const isBig = isWide();
  return (
    <div
      class="app"
      data-look={isDarkPage() ? 'dark' : 'light'}
      data-wide={flag(isBig)}
      data-landscape={flag(isLandscape())}
      data-short={flag(isShort())}
      /* in landscape the buttons are in a row, without room for names beside them */
      data-hello={flag(showsNames && !S.words && !isPicking && !pane && !full && !isLandscape())}
      data-words={flag(S.words)}
      data-still={flag(isStill())}
      /* sizes that drawings and stylesheets share */
      style={{
        '--side': px(paneWidth()),
        '--list': px(listWidth()),
        '--layers': px(BIG.layers),
        '--days': px(BIG.days)
      }}
    >
      <MapView />
      {isBig && <Pointer />}
      <ReliefView />
      {isBig ? <WideLayout /> : <Phone />}
      {full && isBig && <i class="page-veil" data-act="shut:all" />}
      {full && <Cover key={full} id={full} />}
      {isLoadingCommand() && <Loading label="Loading" />}
      {/* always present, so screen readers announce its changes */}
      <div role="status">{S.message && <Toast of={S.message} />}</div>
    </div>
  );
}
