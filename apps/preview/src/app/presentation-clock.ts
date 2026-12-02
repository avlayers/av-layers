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

const same = (a: ShownHour | null, b: ShownHour | null) => a === b || (!!a && !!b && a.build === b.build && a.frame === b.frame);

/**
 * Owns the hour on screen, which every layer shows and the point card reads. While the Field is shown,
 * peeked or not, it leads: the hour it reveals, before its state commits, is the hour. While it is hidden
 * it loads nothing and the selected hour leads; a layer not ready for it keeps its previous hour for up
 * to `LAG_MS`, then shows nothing until its data arrives.
 */
export class PresentationClock {
  private field: ShownHour | null = null;
  private timer: ReturnType<typeof setTimeout> | null = null;

  constructor(private readonly source: { selected(): ShownHour | null; fieldLeads(): boolean }, private readonly participants: readonly ClockParticipant[]) {}

  get displayed(): ShownHour | null { return this.source.fieldLeads() ? this.field : this.source.selected(); }

  /** The Field is about to show `hour`. */
  revealing(hour: ShownHour): void {
    this.field = hour;
    if (!this.source.fieldLeads()) return;
    this.cancel();
    for (const participant of this.participants) participant.show(hour);
  }

  /** The Field's committed picture, or null when it shows none. */
  fieldShown(hour: ShownHour | null): void { this.field = hour; }

  /** Call when the selection or the Field's visibility changes. */
  sync(): void {
    this.cancel();
    const hour = this.source.selected();
    if (this.source.fieldLeads() || !hour) return;
    const late = this.participants.filter(participant => {
      if (!participant.ready(hour)) return true;
      participant.show(hour); return false;
    });
    if (!late.length) return;
    this.timer = setTimeout(() => {
      this.timer = null;
      if (same(this.displayed, hour)) for (const participant of late) participant.show(hour);
    }, LAG_MS);
  }

  dispose(): void { this.cancel(); }

  private cancel(): void { if (this.timer !== null) { clearTimeout(this.timer); this.timer = null; } }
}
