import type { OutlookShiftKit, PinnedBuild, PointHourStars } from '@av/client';
import type { TimelineFrame } from './timeline-model';

/** Told which frames the timeline shows, so the app can prepare them first. */
export interface DayPreviewSource {
  prefer(indices: readonly number[]): void;
}

/** What the app asks of its timeline (the Clock, `shell/clock.ts`) and what the timeline tells the app. */
export interface CompactTimelineOptions {
  onSelect(index: number, history: 'push' | 'replace' | 'none'): void;
  onIntent?(index: number): void;
  timeZone?: string;
  latitude?: number;
  longitude?: number;
  preview?: DayPreviewSource;
  /** A tap, Enter or Space on an outlook chip or the afternoon link: the local day `YYYY-MM-DD`, and whether it is marked. */
  onOutlookDay?(day: string, marked: boolean): void;
  /** The same on a regional rail's link chip (`link` in `update`): the day to open in a temporary GFS view. */
  onLinkDay?(day: string): void;
}
export interface CompactTimeline {
  /** `tail`: the point-only frames past the map, which become outlook chips; `link` ends the rail in a link to GFS's. */
  update(frames: readonly TimelineFrame[], selectedFrame: string | null, disabled?: boolean, tail?: readonly TimelineFrame[], link?: boolean): void;
  cancelGesture(): { changed: boolean; delivered: boolean } | null;
  setTimeZone(timeZone: string): void;
  setMapCenter(latitude: number, longitude: number): void;
  setReadiness?(ready: number, total: number, loading?: boolean): void;
  setHighlightedDays?(days: readonly string[] | null): void;
  /** Visible note while the map still shows another hour (see `shownTimeNote`); empty clears it. */
  setShowing?(text: string): void;
  /** Each frame's stars by frame id, painted on the hours and the day chips; null leaves them plain. */
  setStars?(stars: StarPaint | null): void;
  /** Re-ranks the frames to warm and redraws an open preview: call when the layer, the theme or the camera changes. */
  refreshPreviews?(): void;
  destroy(): void;
}
export interface StarPaint {
  /** Eligible point frames and the scheduled step to each, in ms. */
  readonly windowSteps?: ReadonlyMap<string, number> | undefined;
  readonly stars: ReadonlyMap<string, PointHourStars>;
  readonly palette: { readonly colors: readonly string[]; readonly hatch: string | null };
  readonly state: 'ready' | 'loading' | 'unavailable';
  /** The previous run (`build`) and its stars at the same place, beside the build `stars` come from (`now`): outlook chips mark changed days. */
  readonly previous?: {
    readonly now: PinnedBuild; readonly build: PinnedBuild; readonly stars: ReadonlyMap<string, PointHourStars>;
    /** The comparison and its words, loaded with the read (`outlookShiftKit`). */
    readonly kit: OutlookShiftKit;
  } | undefined;
}
