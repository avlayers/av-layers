/** Gestures. */
import { isWide } from '../../core/size.ts';
import { Line, Sign } from '../parts.tsx';
import { CONTROLS } from '../words.ts';

const KeysButton = () => (
  <button class="guide-line" data-act="show:keys">
    <span>
      <Sign id="kbd" />
    </span>
    <b>Keyboard shortcuts</b>
  </button>
);
export const ControlsPage = () => (
  <>
    {CONTROLS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([icon, text]) => (
          <Line key={icon} sign={<Sign id={icon} />} of={[text]} />
        ))}
      </section>
    ))}
    {isWide() && <KeysButton />}
  </>
);
