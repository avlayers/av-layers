import type { CautionId, OutlookShiftKit, PinnedBuild, PointHourStars } from '@av/client';
import type { TimelineFrame } from './timeline-model';

/** Told which frames the timeline shows, so the app can prepare them first. */
interface FramePreference {
  prefer(indices: readonly number[]): void;
}

/** What the app asks of its timeline (the Clock, `shell/clock.ts`) and what the timeline tells the app. */
export interface ClockOptions {
  onSelect(index: number, history: 'push' | 'replace' | 'none'): void;
  onIntent?(index: number): void;
  timeZone?: string;
  latitude?: number;
  longitude?: number;
  preview?: FramePreference;
  /** A tap, Enter or Space on an outlook chip: the local day `YYYY-MM-DD`, and whether it is marked. */
  onOutlookDay?(day: string, marked: boolean): void;
  /** The same on the Clock's last chip (`link` in `update`): the day to open in `link`. */
  onLinkDay?(day: string, link: TimelineLink): void;
}
/** The Clock's last chip, after the map's last covered afternoon: the next model's map in Auto, else the GFS outlook. */
export interface TimelineLink { readonly name: string; readonly outlook: boolean }
export interface Clock {
  /**
   * `tail`: the point-only frames past the map, which become outlook chips; `link` ends the Clock in a link chip;
   * `hourly`: how many of `frames` are the hourly map, after which days are outlook chips that still move the map.
   */
  update(frames: readonly TimelineFrame[], selectedFrame: string | null, disabled?: boolean, tail?: readonly TimelineFrame[], link?: TimelineLink | null, hourly?: number): void;
  /** Ends a gesture in progress; `changed` when it had moved the map to an hour not yet committed. */
  cancelGesture(): { changed: boolean } | null;
  setTimeZone(timeZone: string): void;
  setMapCenter(latitude: number, longitude: number): void;
  setReadiness(ready: number, total: number, loading?: boolean): void;
  setHighlightedDays(days: readonly string[] | null): void;
  /** Visible note while the map still shows another hour (see `shownTimeNote`); empty clears it. */
  setShowing(text: string): void;
  /** Each frame's stars by frame id, painted on the hours and the day chips; null reads as unavailable (dashed). */
  setStars(stars: StarPaint | null): void;
  /** Re-ranks the frames to warm: call when the layer, the theme or the camera changes. */
  rewarm(): void;
  destroy(): void;
}
export interface StarPaint {
  readonly stars: ReadonlyMap<string, PointHourStars>;
  /** Frames of the open point whose rated hour the card marks with a storm (`PointHour.storm`). */
  readonly storms?: ReadonlySet<string>;
  /** Frames carrying a sub-hazard wind or gust caution (`PointHour.caution`). */
  readonly cautions?: ReadonlyMap<string, CautionId>;
  readonly palette: { readonly colors: readonly string[]; readonly hatch: string | null };
  readonly state: 'ready' | 'loading' | 'unavailable';
  /** The previous run (`build`) and its stars at the same place, beside the build `stars` come from (`now`): outlook chips mark changed days. */
  readonly previous?: {
    readonly now: PinnedBuild; readonly build: PinnedBuild; readonly stars: ReadonlyMap<string, PointHourStars>;
    /** The comparison and its words, loaded with the read (`outlookShiftKit`). */
    readonly kit: OutlookShiftKit;
  } | undefined;
}
