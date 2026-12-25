/** The one screen everything happens on. Drawn again from the state after every change. */
import { Icon, Loading } from '@av/ui';
import { render } from '../core/frames.ts';
import { bring, later } from '../core/later.ts';
import { calm } from '../core/motion.ts';
import { isWaiting } from '../core/run.ts';
import { BIG, isLow, isWide, paneWidth } from '../core/size.ts';
import { isDark, S, type Message } from '../core/state.ts';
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
function Told({ of: { icon, words, text, undo, done } }: { readonly of: Message }) {
  const signs = (
    <>
      <Icon id={icon} size={20} weight={2.2} />
      {text ?? (!undo && <Icon id={done ? 'check' : 'close'} size={20} weight={3} />)}
    </>
  );
  if (!undo)
    return (
      <div class="toast">
        {signs}
        {words !== text && <span class="for-ears">{words}</span>}
      </div>
    );
  return (
    <button class="toast" data-act={undo} aria-label={`${words}. Take it back`}>
      {signs}
      <Icon id="undo" size={22} weight={2.4} />
    </button>
  );
}
/** An attribute that is there or not. */
const mark = (is: boolean): '' | undefined => (is ? '' : undefined);
const px = (value: number): string => `${value}px`;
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
      /* the sizes that drawings and stylesheets share */
      style={
        isBig
          ? { '--list': px(BIG.list), '--side': px(BIG.side), '--layers': px(BIG.layers), '--days': px(BIG.days) }
          : { '--side': px(paneWidth()) }
      }
    >
      <MapView />
      <ReliefView />
      {isBig ? <Big /> : <Phone />}
      {full && isBig && <i class="page-veil" data-act="shut:all" />}
      {full && <Cover key={full} id={full} />}
      {isWaiting() && <Loading label="Loading" />}
      {/* always there, so a screen reader hears what changes in it */}
      <div role="status">{S.message && <Told of={S.message} />}</div>
    </div>
  );
}
