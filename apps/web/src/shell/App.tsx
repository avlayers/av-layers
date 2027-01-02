/** The root component. It is drawn again after every change of the state. */
import { useEffect } from 'preact/hooks';
import {
  BIG,
  isLandscape,
  isLoadingCommand,
  isShort,
  isStill,
  isWide,
  listWidth,
  paneWidth,
  S,
  type Message
} from '@av/state/view';
import { part, usePart } from '../parts/lazy.ts';
import { land } from '@av/tokens';
import { Icon, Loading } from '@av/ui';
import { MapView } from '../map/MapView.tsx';
import { ReliefView } from '../parts/doors.tsx';
import { Cover } from './Cover.tsx';
import { useMessage } from './message.ts';
import { Phone } from './Phone.tsx';
import { isDarkPage } from '../paint/look.ts';

/** The wide layout is loaded only on wide screens. */
const wide = part(() => import('./wide/Wide.tsx').then(m => m.Wide));
function WideLayout() {
  const Wide = usePart(wide);
  return Wide && <Wide />;
}
function Toast({ of }: { readonly of: Message }) {
  const { icon, words, undo } = of;
  useMessage(of, !!undo && !!S.full);
  const text = (
    <>
      <Icon id={icon} />
      {words}
    </>
  );
  if (!undo || S.full) return <div class="toast">{text}</div>;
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
      <ReliefView />
      {isBig ? <WideLayout /> : <Phone />}
      {full && isBig && <i class="page-veil" data-act="shut:all" />}
      {full && <Cover key={full} id={full} />}
      {/* always present, so screen readers announce their changes */}
      <div role="status">{S.message && <Toast of={S.message} />}</div>
      <div role="status">{isLoadingCommand() && <Loading label="Loading" live={false} />}</div>
    </div>
  );
}
