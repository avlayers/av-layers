/** Gestures. */
import { circle, path, placed } from '@av/sky/svg';
import { isWide } from '@av/state/view';
import { nameOfPage } from '../../parts/panes.ts';
import { Art, Line, Sign } from '../parts.tsx';
import { CONTROLS, type ControlRow, type Gesture } from '../words.ts';
import { paneIcons } from '@av/tokens/pane-icons';

const ring = (r: number): string => circle('finger-ring', 0, 0, r);
/** An arrow away from the finger, turned clockwise from the right. */
const way = (turn: number): string => placed({ x: 0, y: 0, turn }, path('finger-way', 'M10 0h8M14 -4l4 4 -4 4'));
/** What surrounds the finger. */
const GESTURES: Readonly<Record<Gesture, string>> = {
  tap: ring(10),
  hold: ring(10) + ring(15),
  swipe: way(0) + way(180),
  'pull-up': way(270),
  'pull-down': way(90),
  move: way(0) + way(90) + way(180) + way(270)
};
const isGesture = (sign: ControlRow[0]): sign is Gesture => sign in GESTURES;
const ControlSign = ({ of }: { readonly of: ControlRow[0] }) =>
  isGesture(of) ? (
    <Art w={44} h={44} from={[-22, -22]} of={GESTURES[of] + circle('finger', 0, 0, 5)} />
  ) : (
    <Sign id={of} />
  );
const KeysButton = () => (
  <button class="guide-line" data-act="show:keys">
    <span>
      <Sign id={paneIcons.kbd} />
    </span>
    <b>{nameOfPage('keys')}</b>
  </button>
);
export const ControlsPage = () => (
  <>
    {CONTROLS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([sign, text, mouse = text]) => {
          const own = isWide() ? mouse : text;
          return own && <Line key={text} sign={<ControlSign of={sign} />} of={[own]} />;
        })}
      </section>
    ))}
    {isWide() && <KeysButton />}
  </>
);
