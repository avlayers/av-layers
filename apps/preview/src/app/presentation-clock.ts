import type { PinnedBuild } from '@av/client';

/** One hour of one build. */
export interface ShownHour { readonly build: PinnedBuild; readonly frame: string }

/** A layer that shows the clock's hour. */
interface ClockParticipant {
  /** Whether `hour` can show now. One that cannot keeps its previous hour for up to `LAG_MS`. */
  ready(hour: ShownHour): boolean;
  /** Shows `hour`, or nothing until its data for it arrives. */
  show(hour: ShownHour): void;
}

/** How long a layer may keep the previous hour while the selected one loads (a guess; tune from the bench). */
export const LAG_MS = 300;

/**
 * Owns the hour on screen, which every layer shows and the point card reads. While the Field is shown,
 * peeked or not, it leads: the hour it reveals, before its state commits, is the hour. While it is hidden
 * it loads nothing and the selected hour leads; a layer not ready for it keeps its previous hour for up
 * to `LAG_MS`, then shows nothing until its data arrives.
 */
export class PresentationClock {
  private field: ShownHour | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;
  private fieldLed: boolean | null = null;
  /** The Field leads again but has not said what it draws yet. */
  private handover = false;

  constructor(private readonly source: { selected(): ShownHour | null; fieldLeads(): boolean }, private readonly participants: readonly ClockParticipant[]) {}

  get displayed(): ShownHour | null { return this.source.fieldLeads() ? this.field : this.source.selected(); }

  /** The Field is about to show `hour`. */
  revealing(hour: ShownHour): void {
    this.field = hour;
    if (!this.source.fieldLeads()) return;
    this.cancel(); this.handover = false;
    for (const participant of this.participants) participant.show(hour);
  }

  /** The Field's committed picture, or null when it shows none. */
  fieldShown(hour: ShownHour | null): void {
    this.field = hour;
    if (this.handover && hour && this.source.fieldLeads()) this.handOver();
  }

  /** Call when the selection or the Field's visibility changes. */
  sync(): void {
    const hour = this.source.selected(), fieldLeads = this.source.fieldLeads();
    if (fieldLeads && this.fieldLed === false) this.handover = true;
    this.fieldLed = fieldLeads;
    if (fieldLeads) {
      this.cancel();
      if (this.handover && this.field) this.handOver();
      return;
    }
    // What a hidden Field drew last is not what it will draw when shown; it says so again then.
    this.handover = false; this.field = null;
    if (!hour) { this.cancel(); return; }
    let late = false;
    for (const participant of this.participants) {
      if (participant.ready(hour)) participant.show(hour); else late = true;
    }
    if (!late) { this.cancel(); return; }
    // The wait counts from the first late hour, so a scrub never keeps an old picture longer.
    this.timer ??= setTimeout(() => {
      this.timer = null;
      const now = this.source.fieldLeads() ? null : this.source.selected();
      if (now) for (const participant of this.participants) if (!participant.ready(now)) participant.show(now);
    }, LAG_MS);
  }

  /** A Field shown again may still draw an older hour while the selected one loads: every layer follows it. */
  private handOver(): void {
    this.handover = false;
    for (const participant of this.participants) participant.show(this.field!);
  }

  /** Drops a pending wait, for a page hide or teardown. */
  cancel(): void { if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; } }
}
