/** What fingers do. */
import { isWide } from '../../core/size.ts';
import { Line, Sign } from '../parts.tsx';
import { HANDS } from '../words.ts';

const KeysButton = () => (
  <button class="guide-line" data-act="show:keys">
    <span>
      <Sign id="kbd" />
    </span>
    <b>Shortcut keys</b>
  </button>
);
export const HandsPage = () => (
  <>
    {HANDS.map(([title, rows]) => (
      <section key={title}>
        <h2>{title}</h2>
        {rows.map(([icon, text]) => (
          <Line key={icon} sign={<Sign id={icon} />} said={[text]} />
        ))}
      </section>
    ))}
    {isWide() && <KeysButton />}
  </>
);
