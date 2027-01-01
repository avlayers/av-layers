/** A status may suggest changing the hour or model. Always explain it first and let the pilot keep the current selection. */
import { useLayoutEffect, useRef } from 'preact/hooks';
import type { Status } from '../parts/forecast-status.ts';

interface Props {
  readonly problems: readonly Status[];
  readonly wrong: string;
  readonly close: () => void;
}
export function Details({ problems, wrong, close }: Props) {
  const ref = useRef<HTMLDialogElement>(null);
  useLayoutEffect(() => ref.current!.showModal(), []);
  const dismiss = () => ref.current!.close();
  return (
    <dialog
      class="forecast-status"
      aria-label="Forecast status"
      aria-describedby="status-reasons"
      ref={ref}
      onClose={close}
      onKeyDown={event => event.stopPropagation()}
    >
      <p id="status-reasons">{wrong}</p>
      <div>
        <button onClick={dismiss}>Close</button>
        <button data-act="retry" onClick={dismiss}>
          Retry
        </button>
        {problems.map(
          ({ act, action }) =>
            act && (
              <button key={act} data-act={act} onClick={dismiss}>
                {action}
              </button>
            )
        )}
      </div>
    </dialog>
  );
}
