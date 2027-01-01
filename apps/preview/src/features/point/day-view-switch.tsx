import type { PointViewMode } from '@av/windgram';
import { Glyph } from '../../ui/glyphs';

const DAY_VIEWS: readonly { readonly mode: PointViewMode; readonly label: string; readonly glyph: 'day' | 'days' }[] = [
  { mode: '1d', label: '1 day', glyph: 'day' },
  { mode: '3d', label: '3 days', glyph: 'days' }
];

/** The Windgram's 1 day | 3 days switch, on the day row's top edge; CSS shows it while the Windgram has day views. */
export function DayViewSwitch(props: { mode: PointViewMode; hidden: boolean; onMode?: (mode: PointViewMode) => void }) {
  return (
    <div class="day-views" role="group" aria-label="Windgram days" hidden={props.hidden}>
      {DAY_VIEWS.map(view => (
        <button key={view.mode} type="button" class="day-view" value={view.mode} aria-label={view.label} data-short={view.mode} aria-pressed={props.mode === view.mode} onClick={() => props.onMode?.(view.mode)}>
          <Glyph id={view.glyph} width={view.glyph === 'day' ? 9 : 13} height={11} /><span>{view.label}</span>
        </button>
      ))}
    </div>
  );
}
