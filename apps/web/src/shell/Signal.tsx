/** The first problem sets the chip's icon. All problems are available in words. */
import { useState } from 'preact/hooks';
import { S } from '@av/state/view';
import { Icon, Loading } from '@av/ui';
import type { Status } from '../parts/forecast-status.ts';
import { statusNow, type Lost } from './status.ts';
import { Details } from './Details.tsx';

interface ChipProps {
  readonly problems: readonly Status[];
  readonly lost: readonly Lost[];
}
function Chip({ problems, lost }: ChipProps) {
  const [open, show] = useState(false);
  const names = lost.flatMap(({ name, hint }) => (hint ? [] : [name]));
  const hints = lost.map(item => item.hint);
  const isHint = !problems.length && !names.length;
  const missing = names.length ? `Missing on the map: ${names.join(', ')}` : '';
  const wrong = [...problems.map(p => p.label), missing, ...hints].filter(Boolean).join('. ');
  const { icon, from } = problems[0] ?? { icon: 'off' };
  const inspect = problems.length + lost.length > 1 || !!problems[0]?.act;
  // Keep the chip clear of the map controls. Details names every missing overlay.
  const overlay = lost.find(item => item.id === 'airspace') ?? lost[0];
  const close = () => show(false);
  const action = inspect ? 'Details' : 'Retry';
  const command = isHint ? 'zoom:3' : (`retry:${wrong}` as const);
  return (
    <>
      <div class="signal" role="status" data-late={icon === 'clock' ? '' : undefined}>
        <button
          data-act={inspect ? undefined : command}
          onClick={inspect ? () => show(true) : undefined}
          aria-haspopup={inspect ? 'dialog' : undefined}
          aria-label={isHint ? wrong : `${wrong}. ${action}`}
        >
          <Icon id={isHint ? 'plus' : icon} size="sm" />
          {from}
          {overlay && <Icon id={overlay.icon} size="sm" />}
        </button>
      </div>
      {open && <Details problems={problems} wrong={wrong} close={close} />}
    </>
  );
}
export function Signal() {
  const { waits, problems, lost } = statusNow();
  return (
    <>
      {waits && <Loading label="Loading the forecast" />}
      {!!(problems.length || lost.length) && <Chip key={S.full} problems={problems} lost={lost} />}
    </>
  );
}
