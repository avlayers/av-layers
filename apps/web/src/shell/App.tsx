/** The one screen everything happens on. Drawn again from the state after every change. */
import { Icon, Toast } from '@av/ui';
import { bring, later } from '../core/later.ts';
import { calm } from '../core/motion.ts';
import { render } from '../core/run.ts';
import { isLow, isWide, paneWidth } from '../core/size.ts';
import { isDark, S } from '../core/state.ts';
import { MapView } from '../map/MapView.tsx';
import { ReliefView } from '../parts/doors.tsx';
import { Cover } from './Cover.tsx';
import { Phone } from './Phone.tsx';

/** A big screen has a page of its own; phones never load it. */
const wide = later(async () => (await import('./wide/Wide.tsx')).Wide);
const AGAIN_MS = 3000;
function Big() {
  const Wide = bring(wide, () => {
    setTimeout(render, AGAIN_MS);
  });
  return Wide && <Wide />;
}
function Message() {
  if (!S.toast) return null;
  const { icon, text, done } = S.toast;
  return (
    <Toast>
      <Icon id={icon} size={20} weight={2.2} />
      {text ?? <Icon id={done ? 'check' : 'close'} size={20} weight={3} />}
    </Toast>
  );
}
/** An attribute that is there or not. */
const mark = (is: boolean): '' | undefined => (is ? '' : undefined);
export function App() {
  const { words, hello, pane, full } = S;
  const isBig = isWide();
  return (
    <div
      class="app"
      data-look={isDark() ? 'dark' : 'light'}
      data-wide={mark(isBig)}
      data-low={mark(isLow())}
      data-words={mark(words)}
      data-hello={mark(hello && !pane && !full)}
      data-still={mark(calm())}
      style={{ '--side': `${paneWidth()}px` }}
    >
      <MapView />
      <ReliefView />
      {isBig ? <Big /> : <Phone />}
      {full && isBig && <i class="page-veil" data-act="shut:all" />}
      {full && <Cover key={full} name={full} />}
      <Message />
    </div>
  );
}
