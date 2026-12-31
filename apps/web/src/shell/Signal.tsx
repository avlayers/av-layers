/** Status chip over the map: offline, saved data, failed requests, a substitute model, or an outdated run. */
import { Icon, Loading } from '@av/ui';
import { statusNow, type Lost, type Status } from './status.ts';

/** Steps closer, for an overlay that a view of this size does not have. */
const CLOSER = 'zoom:3';
interface ChipProps {
  readonly of: Status;
  readonly lost: readonly Lost[];
}
function Chip({ of: { icon, from, label, act, action = 'Retry' }, lost }: ChipProps) {
  if (!label && !lost.length) return null;
  const names = lost.flatMap(({ name, hint }) => (hint ? [] : [name]));
  const hints = lost.map(item => item.hint);
  const isHint = !label && !names.length;
  const missing = names.length ? `Missing on the map: ${names.join(', ')}` : '';
  const wrong = [label, missing, ...hints].filter(Boolean).join('. ');
  return (
    <div class="signal" role="status" data-late={icon === 'clock' ? '' : undefined}>
      <button
        data-act={isHint ? CLOSER : (act ?? `retry:${wrong}`)}
        aria-label={isHint ? wrong : `${wrong}. ${action}`}
      >
        <Icon id={isHint ? 'plus' : icon} size="sm" />
        {from}
        {lost.map(overlay => (
          <Icon key={overlay.name} id={overlay.icon} size="sm" />
        ))}
      </button>
    </div>
  );
}
export function Signal() {
  const { waits, status, lost } = statusNow();
  return (
    <>
      {waits && <Loading label="Loading the forecast" />}
      <Chip of={status} lost={lost} />
    </>
  );
}
