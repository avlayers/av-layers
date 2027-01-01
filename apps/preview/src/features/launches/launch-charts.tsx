import type { ComponentChildren, Ref } from 'preact';
import { useEffect, useImperativeHandle, useRef, useState } from 'preact/hooks';
import type { PinnedBuild, PointSeries } from '@av/client';
import { mountLaunchDeck, type LaunchDeckController } from '@av/windgram/launch-deck';
import { TermTip } from '../../ui/term-tip';
import { constrainedNetwork } from '../../platform/connection';
import { whenIdle } from '../../platform/idle';
import { groundAlong } from '../route/route-ground';

export type ChartControls = Pick<LaunchDeckController, 'stepHour' | 'selectDay'>;

interface ChartProps {
  readonly controls: Ref<ChartControls>;
  readonly options: Parameters<typeof mountLaunchDeck>[3];
  readonly build: PinnedBuild | null;
  readonly series: PointSeries | null;
  readonly isSwitching: boolean;
  readonly showLoadingSkeleton: boolean;
  readonly children: ComponentChildren;
}

/** One synchronized deck for this build and point. The dock and keys can only move its selection. */
export function LaunchCharts({ controls, options, build, series, isSwitching, showLoadingSkeleton, children }: ChartProps) {
  const deckRef = useRef<LaunchDeckController | null>(null);
  const windgramHost = useRef<HTMLDivElement>(null);
  const windgramKeyHost = useRef<HTMLDivElement>(null);
  const meteogramHost = useRef<HTMLDivElement>(null);
  const meteogramKeyHost = useRef<HTMLDivElement>(null);
  const soundingHost = useRef<HTMLDivElement>(null);
  const soundingHourHost = useRef<HTMLSpanElement>(null);
  const soundingKeyHost = useRef<HTMLDivElement>(null);
  const [hasSounding, setHasSounding] = useState(true);
  const seriesLoading = options.loading;
  const showSeries = Boolean(build && series);
  const staleAttr = isSwitching ? '' : undefined;

  useImperativeHandle(controls, () => ({
    stepHour: delta => deckRef.current?.stepHour(delta),
    selectDay: day => deckRef.current?.selectDay(day)
  }), []);

  // The hill's terrain tiles (130-480 kB) wait until the forecast has loaded and the page idles; Save-Data skips them.
  const [hillReady, setHillReady] = useState(false);
  useEffect(() => {
    if (hillReady || !series || seriesLoading || constrainedNetwork()) return;
    return whenIdle(() => setHillReady(true));
  }, [hillReady, series, seriesLoading]);

  useEffect(() => {
    if (!build || !series || !windgramHost.current || !meteogramHost.current || !soundingHost.current) return;
    const opts = { ...options, groundAlong: hillReady ? groundAlong : undefined, onSoundingAvailable: setHasSounding };
    if (!deckRef.current) {
      deckRef.current = mountLaunchDeck({
        windgram: windgramHost.current,
        windgramKey: windgramKeyHost.current,
        meteogram: meteogramHost.current,
        meteogramKey: meteogramKeyHost.current,
        sounding: soundingHost.current,
        soundingHour: soundingHourHost.current,
        soundingKey: soundingKeyHost.current
      }, series, build, opts);
    } else {
      deckRef.current.refresh(series, opts);
    }
  }, [build, series, options, hillReady]);

  // Dispose deck when build, expiry, or coordinates change
  useEffect(() => () => {
    deckRef.current?.dispose();
    deckRef.current = null;
  }, [build, options.point.lat, options.point.lon]);

  const keyPop = (label: string, hostRef: { current: HTMLDivElement | null }) => (
    <details class="launch-pop launch-key-pop pop">
      <summary class="launch-chip" aria-label={label}>Key</summary>
      <div class="launch-key-body pop-body av-windgram-key" ref={hostRef} />
    </details>
  );

  return (
    <>
      <section class="launch-card-panel launch-wg-panel" inert={isSwitching} aria-labelledby="launch-wg-heading">
        <div class="launch-panel-head">
          <h2 id="launch-wg-heading" class="launch-panel-title">Windgram</h2>
          <div class="launch-panel-tools">
            <TermTip term="windgram" class="launch-chip" ariaLabel="What is a Windgram?">?</TermTip>
            {keyPop('Windgram key', windgramKeyHost)}
          </div>
        </div>
        {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Windgram…</div> : null}
        <div class="launch-chart-host av-chart" ref={windgramHost} hidden={!showSeries} data-stale={staleAttr} />
      </section>

      <section class="launch-card-panel launch-mg-panel" inert={isSwitching} aria-labelledby="launch-mg-heading">
        <div class="launch-panel-head">
          <h2 id="launch-mg-heading" class="launch-panel-title">Meteogram</h2>
          <div class="launch-panel-tools">
            <TermTip term="meteogram" class="launch-chip" ariaLabel="What is a Meteogram?">?</TermTip>
            {keyPop('Meteogram key', meteogramKeyHost)}
          </div>
        </div>
        {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Meteogram…</div> : null}
        <div class="launch-chart-host av-windgram-meteogram" role="region" aria-label="Meteogram" tabIndex={0} ref={meteogramHost} hidden={!showSeries} data-stale={staleAttr} />
      </section>

      <div class="launch-lower-grid" inert={isSwitching}>
        <section class="launch-card-panel launch-snd-panel" aria-labelledby="launch-snd-heading" hidden={!hasSounding && series !== null}>
          <div class="launch-panel-head">
            <h2 id="launch-snd-heading" class="launch-panel-title">Sounding (Skew-T)</h2>
            <div class="launch-panel-tools">
              <TermTip term="sounding" class="launch-chip" ariaLabel="What is a Sounding?">?</TermTip>
              <span class="launch-sounding-hour" ref={soundingHourHost} />
              {keyPop('Sounding key', soundingKeyHost)}
            </div>
          </div>
          {showLoadingSkeleton ? <div class="launch-chart-skeleton" role="status">Loading Sounding…</div> : null}
          <div class="launch-chart-host launch-sounding-host av-chart" ref={soundingHost} hidden={!showSeries} data-stale={staleAttr} />
        </section>

        {children}
      </div>
    </>
  );
}
