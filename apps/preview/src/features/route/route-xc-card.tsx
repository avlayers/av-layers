import { KPH_PER_MPS } from '@av/contracts/units';
import type { DisplayUnits } from '@av/client';
import type { ReadonlySignal, Signal } from '@preact/signals';
import type { RouteSample, SpeedSpan, Turnpoint } from '@av/client/route/model';
import { roughArrival } from '@av/contracts/route-limits';
import { groundArrivalRangeMs } from '@av/client/route/reading';
import { useMemo } from 'preact/hooks';
import { distanceText } from '../../ui/distance';
import { createFaiMapOverlay, formatAirDuration, scoreRoute, taskBadge, taskLabel, type FaiMapOverlay, type XcRouteScore } from './route-fai';
import type { RouteProfile } from './route-profile';

export interface XcDurationReadout {
  /** Formatted time in air (`1:04`, `≈1:04`, `1:10–1:46`, `…`, or `—`). */
  readonly text: string;
  /** Optional terse qualifier (e.g. `Still air` while dragging). */
  readonly note?: string;
}

interface RouteXcCardProps {
  readonly points: readonly Turnpoint[];
  readonly score?: XcRouteScore;
  readonly units: DisplayUnits;
  readonly duration: XcDurationReadout;
  readonly open: boolean;
  readonly onToggle: () => void;
}

/**
 * Compact right-pane XC readout: collapsed by default to just route distance (plus FAI/Flat tag
 * when scored as a triangle), expanding on tap to show XContest points and time in air only.
 */
export function RouteXcCard({ points, score: providedScore, units, duration, open, onToggle }: RouteXcCardProps) {
  const score = useMemo(() => providedScore ?? scoreRoute(points), [providedScore, points]);

  if (points.length < 2) return null;

  const badge = taskBadge(score);
  const distance = distanceText(score.scoredDistanceM, units);
  const pointsValue = `${score.points < 100 ? score.points.toFixed(1) : String(Math.round(score.points))} pt`;
  const multiplierText = `${score.multiplier.toFixed(1)} pt/km · ${taskLabel(score)}`;

  return (
    <aside id="route-xc-card" class="route-xc glass" aria-label="XC route summary" data-open={open ? '' : undefined} data-kind={score.kind}>
      <button
        type="button"
        class="route-xc-head"
        aria-expanded={open}
        aria-controls="route-xc-details"
        aria-label={`${open ? 'Collapse' : 'Expand'} XC summary: ${distance}${badge ? `, ${taskLabel(score)}` : ''}`}
        onClick={onToggle}
      >
        {badge ? <span class="route-xc-tag" data-kind={score.kind}>{badge}</span> : null}
        <span class="route-xc-val">{distance}</span>
        <i class="route-chevron" aria-hidden="true" />
      </button>
      {open ? (
        <div id="route-xc-details" class="route-xc-body">
          <span class="route-xc-lbl">Points<span class="route-xc-sub">{multiplierText}</span></span>
          <span class="route-xc-val">{pointsValue}</span>
          <span class="route-xc-lbl">Duration{duration.note ? <span class="route-xc-sub">{duration.note}</span> : null}</span>
          <span class="route-xc-val">{duration.text}</span>
        </div>
      ) : null}
    </aside>
  );
}

export interface XcDurationInput {
  readonly dragDistanceM: number | null;
  readonly speedKmh: number;
  readonly unavailable: boolean;
  readonly pending: boolean;
  readonly loading: boolean;
  readonly blocked: boolean;
  readonly durationMs: number | null;
  readonly approximate: boolean;
  readonly groundSpeed: boolean;
}

/** Formats live drag still-air duration so an active drag never reads as a forecast duration. */
export function dragDurationReadout(totalDistanceM: number, speedKmh: number): XcDurationReadout {
  const text = speedKmh > 0 && totalDistanceM > 0 ? formatAirDuration((totalDistanceM / (speedKmh / KPH_PER_MPS)) * 1000) : '—';
  return text === '—' ? { text } : { text: `≈${text}`, note: 'Still air' };
}

/** Duration readout matching RouteStrip's forecast honesty: still-air only while dragging, `—` on blocked/expired/unforecast. */
export function xcDurationReadout(input: XcDurationInput): XcDurationReadout {
  if (input.dragDistanceM !== null) return dragDurationReadout(input.dragDistanceM, input.speedKmh);
  if (input.unavailable) return { text: '—' };
  if (input.pending) return { text: input.loading ? '…' : '—' };
  if (input.blocked || input.durationMs === null || !Number.isFinite(input.durationMs) || input.durationMs <= 0) return { text: '—' };
  const pre = input.approximate ? '≈' : '';
  if (input.groundSpeed) {
    const [earlyMs, lateMs] = groundArrivalRangeMs(0, input.durationMs);
    const early = formatAirDuration(earlyMs), late = formatAirDuration(lateMs);
    return { text: early === late ? `${pre}${early}` : `${pre}${early}–${late}` };
  }
  return { text: `${pre}${formatAirDuration(input.durationMs)}` };
}

type EtaFn = (samples: readonly RouteSample[], atM: number, speedSpans?: readonly SpeedSpan[], startMs?: number, blockedAtM?: number | null, launchDwellMs?: number) => number | null;
type CoverageFn = (profile: RouteProfile | null, failed: boolean, length?: number) => { readonly unforecast: number; readonly unknownEnd: boolean };
type ViewSignals = { readonly forecast: ReadonlySignal<{ readonly expired?: boolean }>; readonly intent: ReadonlySignal<{ readonly units: DisplayUnits }> };

/** Installs the FAI map overlay on `editor` and returns the signal-isolated XC card component. */
export function installXc(
  editor: { setFai(overlay: FaiMapOverlay): void },
  points: ReadonlySignal<readonly Turnpoint[]>,
  preview: ReadonlySignal<readonly Turnpoint[] | null>,
  complete: ReadonlySignal<RouteProfile | null>,
  failed: ReadonlySignal<'forecast' | 'terrain' | null>,
  view: ViewSignals,
  flown: ReadonlySignal<{ readonly covered: boolean } | null>,
  loading: ReadonlySignal<boolean>,
  speedKmh: ReadonlySignal<number>,
  stepHours: ReadonlySignal<number | undefined>,
  open: Signal<boolean>,
  etaAt: EtaFn,
  coverage: CoverageFn
) {
  const faiOverlay = createFaiMapOverlay();
  editor.setFai(faiOverlay);
  return function RouteXcOverlay() {
    const pv = preview.value;
    const pts = pv ?? points.value;
    const done = complete.value;
    const fresh = pv === null && done && done.points === points.value ? done : null;
    const length = fresh?.cumulative.at(-1) ?? 0;
    const cov = fresh ? coverage(fresh, false, length) : null;
    const blocked = Boolean(cov?.unknownEnd || fresh?.blockedAtM != null || fresh?.legSpeedMps.includes(null));
    const eta = fresh && !fresh.pending && !blocked
      ? etaAt(fresh.samples, length, fresh.speedSpans, fresh.startMs, fresh.blockedAtM, fresh.launchDwellMs)
      : null;
    const durationMs = fresh && eta !== null ? eta - fresh.startMs : null;
    const rough = Boolean(cov && roughArrival(cov.unforecast, length));
    const score = faiOverlay.score(pts);
    const duration = xcDurationReadout({
      dragDistanceM: pv ? score.totalDistanceM : null,
      speedKmh: speedKmh.value,
      unavailable: failed.value === 'forecast' || Boolean(view.forecast.value.expired) || Boolean(flown.value && !flown.value.covered),
      pending: !fresh || Boolean(fresh.pending) || loading.value,
      loading: loading.value,
      blocked,
      durationMs,
      approximate: rough || (stepHours.value ?? 1) > 1,
      groundSpeed: (fresh?.speedMode ?? 'air') === 'ground'
    });
    return (
      <RouteXcCard
        points={pts}
        score={score}
        units={view.intent.value.units}
        duration={duration}
        open={open.value}
        onToggle={() => { open.value = !open.value; }}
      />
    );
  };
}
